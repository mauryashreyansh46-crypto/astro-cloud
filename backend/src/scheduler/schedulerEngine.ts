import { createServerBackup } from '../backups/backupManager';
import { db } from '../database/connection';
import { callRemoteNode, getNodeForServer, isRemoteNode } from '../nodes/nodeBridge';
import { processManager } from '../processes/ServerProcessManager';
import { getNextCronDate, matchesCron } from '../utils/cron';
import { logger } from '../utils/logger';

let schedulerTimer: NodeJS.Timeout | null = null;
let lastCheckedMinute = -1;

async function getRemoteMeta(server: any) {
    const egg = await db.queryOne<{ software_type: string }>('SELECT software_type FROM eggs WHERE id = ?', [server.egg_id]);
    const alloc = await db.queryOne<{ port: number }>('SELECT port FROM allocations WHERE id = ?', [server.allocation_id]);
    const vars = await db.query<{ env_variable: string; variable_value: string }>(
        `SELECT ev.env_variable, sv.variable_value
         FROM server_variables sv
         JOIN egg_variables ev ON ev.id = sv.variable_id
         WHERE sv.server_id = ?`,
        [server.id]
    );
    const map = new Map(vars.map((v) => [v.env_variable, v.variable_value]));
    return {
        software: egg?.software_type || 'paper',
        mcVersion: map.get('MINECRAFT_VERSION') || 'latest',
        jarFile: map.get('SERVER_JARFILE') || 'server.jar',
        port: Number(alloc?.port || 25565),
        name: server.name || 'Astro Cloud Server',
        memory: Number(server.memory || 0),
        startup: server.startup,
    };
}

export async function executeSchedule(scheduleId: number): Promise<void> {
    const schedule = await db.queryOne<any>('SELECT * FROM schedules WHERE id = ?', [scheduleId]);
    if (!schedule) return;

    const server = await db.queryOne<any>('SELECT * FROM servers WHERE id = ?', [schedule.server_id]);
    if (!server || server.status === 'suspended') return;

    const node = await getNodeForServer(server.node_id);
    const remote = isRemoteNode(node);

    if (schedule.only_when_online) {
        if (remote) {
            try {
                const stats = await callRemoteNode<any>(node!, 'GET', `/agent/servers/${server.uuid}/resources`);
                if (stats?.state !== 'running') return;
            } catch {
                return;
            }
        } else if (processManager.getState(server.uuid) !== 'running') {
            return;
        }
    }

    const tasks = await db.query<any>('SELECT * FROM tasks WHERE schedule_id = ? ORDER BY sequence_id ASC', [
        schedule.id,
    ]);

    await db.execute('UPDATE schedules SET is_processing = 1 WHERE id = ?', [schedule.id]);

    try {
        for (const task of tasks) {
            if (task.time_offset > 0) {
                await new Promise((r) => setTimeout(r, Math.min(task.time_offset, 900) * 1000));
            }
            try {
                if (task.action === 'command') {
                    if (remote) {
                        await callRemoteNode(node!, 'POST', `/agent/servers/${server.uuid}/command`, {
                            command: task.payload,
                        });
                    } else {
                        processManager.sendCommand(server.uuid, task.payload);
                    }
                } else if (task.action === 'power') {
                    const sig = task.payload as 'start' | 'stop' | 'restart' | 'kill';
                    if (remote) {
                        const serverMeta = await getRemoteMeta(server);
                        await callRemoteNode(node!, 'POST', `/agent/servers/${server.uuid}/power`, {
                            action: sig,
                            serverMeta,
                        });
                    } else {
                        await processManager.handlePowerAction(server.id, sig);
                    }
                } else if (task.action === 'backup') {
                    if (remote) {
                        const created = await callRemoteNode<any>(node!, 'POST', `/agent/servers/${server.uuid}/backups`, {
                            name: `Scheduled Backup (${schedule.name})`,
                            ignoredFiles: task.payload || '',
                        });
                        if (created?.uuid) {
                            await db.execute(
                                `INSERT INTO backups (server_id, uuid, is_successful, is_locked, name, ignored_files, disk, checksum, bytes, completed_at)
                                 VALUES (?, ?, 1, 0, ?, ?, 'remote', ?, ?, CURRENT_TIMESTAMP)`,
                                [
                                    server.id,
                                    created.uuid,
                                    `Scheduled Backup (${schedule.name})`,
                                    task.payload || '',
                                    created.checksum || null,
                                    Number(created.bytes || 0),
                                ]
                            );
                        }
                    } else {
                        await createServerBackup({
                            serverId: server.id,
                            serverUuid: server.uuid,
                            name: `Scheduled Backup (${schedule.name})`,
                            ignoredFiles: task.payload || '',
                            isLocked: false,
                        });
                    }
                }
            } catch (err) {
                logger.warn('Scheduled task execution failed', {
                    scheduleId: schedule.id,
                    taskId: task.id,
                    err: String(err),
                });
                if (!task.continue_on_failure) {
                    break;
                }
            }
        }
    } finally {
        let nextRunStr: string | null = null;
        try {
            const nextDate = getNextCronDate({
                minute: schedule.cron_minute,
                hour: schedule.cron_hour,
                dayOfMonth: schedule.cron_day_of_month,
                month: schedule.cron_month,
                dayOfWeek: schedule.cron_day_of_week,
            });
            nextRunStr = nextDate.toISOString().slice(0, 19).replace('T', ' ');
        } catch {
            nextRunStr = null;
        }
        await db.execute(
            'UPDATE schedules SET is_processing = 0, last_run_at = CURRENT_TIMESTAMP, next_run_at = ? WHERE id = ?',
            [nextRunStr, schedule.id]
        );
    }
}

async function tickScheduler(): Promise<void> {
    const now = new Date();
    const minuteKey = Math.floor(now.getTime() / 60000);
    if (minuteKey === lastCheckedMinute) return;
    lastCheckedMinute = minuteKey;

    const schedules = await db.query<any>('SELECT * FROM schedules WHERE is_active = 1 AND is_processing = 0');
    for (const schedule of schedules) {
        try {
            const matches = matchesCron(
                {
                    minute: schedule.cron_minute,
                    hour: schedule.cron_hour,
                    dayOfMonth: schedule.cron_day_of_month,
                    month: schedule.cron_month,
                    dayOfWeek: schedule.cron_day_of_week,
                },
                now
            );
            if (matches) {
                executeSchedule(schedule.id).catch((err) =>
                    logger.error('Schedule execution error', { scheduleId: schedule.id, err: String(err) })
                );
            }
        } catch (err) {
            logger.warn('Invalid cron on schedule', { scheduleId: schedule.id, err: String(err) });
        }
    }
}

export function startScheduler(): void {
    if (schedulerTimer) return;
    // Clear any stale `is_processing = 1` locks left over from a previous crash/restart
    void db.execute('UPDATE schedules SET is_processing = 0 WHERE is_processing = 1').catch(() => {});
    schedulerTimer = setInterval(() => {
        tickScheduler().catch((err) => logger.error('Scheduler tick error', { err: String(err) }));
    }, 15_000);
    schedulerTimer.unref?.();
}

export function stopScheduler(): void {
    if (schedulerTimer) {
        clearInterval(schedulerTimer);
        schedulerTimer = null;
    }
}
