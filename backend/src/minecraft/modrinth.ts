import fs from 'node:fs';
import path from 'node:path';

const USER_AGENT = 'AstroCloud/2.0 (https://astrocloud.local)';

export interface ModrinthHit {
    project_id: string;
    slug: string;
    title: string;
    description: string;
    downloads: number;
    icon_url: string | null;
    author: string;
    categories: string[];
    versions: string[];
}

export async function searchModrinthProjects(
    query: string,
    softwareType = 'paper',
    limit = 16
): Promise<ModrinthHit[]> {
    const sw = softwareType.toLowerCase();
    const isModded = sw === 'fabric' || sw === 'forge' || sw === 'neoforge';
    const projectType = isModded ? 'mod' : 'plugin';
    const loaderFacet = isModded ? sw : sw === 'purpur' ? 'purpur' : 'paper';

    const facets = JSON.stringify([
        [`project_type:${projectType}`],
        [`categories:${loaderFacet}`, ...(isModded ? [] : ['categories:spigot', 'categories:bukkit'])],
    ]);

    const params = new URLSearchParams({
        query: query || '',
        limit: String(Math.min(30, Math.max(1, limit))),
        facets,
        index: query ? 'relevance' : 'downloads',
    });

    const res = await fetch(`https://api.modrinth.com/v2/search?${params.toString()}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    });
    if (!res.ok) {
        throw new Error(`Modrinth search failed (HTTP ${res.status})`);
    }
    const data = (await res.json()) as { hits?: ModrinthHit[] };
    return data.hits || [];
}

export async function installModrinthProject(
    projectId: string,
    serverDir: string,
    softwareType = 'paper',
    mcVersion?: string,
    versionId?: string
): Promise<{ filename: string; folder: string; versionNumber: string }> {
    const sw = softwareType.toLowerCase();
    const isModded = sw === 'fabric' || sw === 'forge' || sw === 'neoforge';
    const targetFolder = isModded ? 'mods' : 'plugins';
    const destDir = path.join(serverDir, targetFolder);
    fs.mkdirSync(destDir, { recursive: true });

    const res = await fetch(`https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}/version`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    });
    if (!res.ok) {
        throw new Error(`Failed to fetch Modrinth versions (HTTP ${res.status})`);
    }
    const versions = (await res.json()) as Array<{
        id?: string;
        version_number: string;
        game_versions?: string[];
        loaders?: string[];
        files?: Array<{ url: string; filename: string; primary?: boolean }>;
    }>;

    if (!Array.isArray(versions) || versions.length === 0) {
        throw new Error('No downloadable versions found on Modrinth for this project.');
    }

    const matched =
        (versionId ? versions.find((v) => v.id === versionId || v.version_number === versionId) : undefined) ||
        versions.find(
            (v) =>
                (!mcVersion || mcVersion === 'latest' || v.game_versions?.includes(mcVersion)) &&
                v.loaders?.some((l) => l.toLowerCase() === sw || (!isModded && ['paper', 'spigot', 'bukkit', 'purpur'].includes(l.toLowerCase())))
        ) ||
        versions.find((v) => !mcVersion || mcVersion === 'latest' || v.game_versions?.includes(mcVersion)) ||
        versions[0];

    const file = matched.files?.find((f) => f.primary) || matched.files?.[0];
    if (!file?.url) {
        throw new Error('No jar file available for selected Modrinth version.');
    }

    const dlRes = await fetch(file.url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' });
    if (!dlRes.ok) {
        throw new Error(`Download failed (HTTP ${dlRes.status})`);
    }
    const buf = Buffer.from(await dlRes.arrayBuffer());
    const safeFilename = path.basename(file.filename || `${projectId}.jar`);
    fs.writeFileSync(path.join(destDir, safeFilename), buf);

    return {
        filename: safeFilename,
        folder: targetFolder,
        versionNumber: matched.version_number,
    };
}
