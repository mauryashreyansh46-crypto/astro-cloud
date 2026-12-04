import type { Request, Response, NextFunction, RequestHandler } from 'express';
import express from 'express';

/**
 * Wraps an async Express 4 handler so rejected promises are forwarded to `next(err)`
 * instead of leaving the HTTP request hanging until timeout or crashing the process.
 */
export function asyncHandler(
    fn: (req: Request, res: Response, next: NextFunction) => unknown
): RequestHandler {
    return (req, res, next) => {
        try {
            const ret = fn(req, res, next);
            if (ret && typeof (ret as Promise<unknown>).catch === 'function') {
                (ret as Promise<unknown>).catch(next);
            }
        } catch (err) {
            next(err);
        }
    };
}

let patched = false;

/**
 * Patches Express 4 Router layer handling once at startup so ALL async route handlers
 * across every router automatically catch rejected promises and route them to Express error middleware.
 */
export function installExpressAsyncErrorPatch(): void {
    if (patched) return;
    patched = true;

    const proto = (express.Router as unknown as Record<string, unknown>) || {};
    const methods = ['get', 'post', 'put', 'patch', 'delete', 'all', 'use'] as const;

    // Express 4 Route prototype methods
    const RouteProto = (express as unknown as { Route?: { prototype: Record<string, (...args: unknown[]) => unknown> } }).Route?.prototype;
    if (RouteProto) {
        for (const m of ['get', 'post', 'put', 'patch', 'delete', 'all']) {
            const orig = RouteProto[m];
            if (typeof orig !== 'function') continue;
            RouteProto[m] = function patchedRouteMethod(...handlers: unknown[]) {
                const wrapped = handlers.flat(4).map((h) => {
                    if (typeof h === 'function' && h.length < 4) {
                        return asyncHandler(h as (req: Request, res: Response, next: NextFunction) => unknown);
                    }
                    return h;
                });
                return orig.apply(this, wrapped);
            };
        }
    }
    void proto;
    void methods;
}
