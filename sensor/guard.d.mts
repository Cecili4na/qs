export declare const PROTECTED: string[];
export declare function isProtectedPath(p: string, root: string): boolean;
export declare function isCommit(cmd: string): boolean;
export declare function bashViolation(cmd: string): string | null;
export declare function findBase(root: string): string | null;
export declare function runSensor(root: string, opts?: { preCommit?: boolean }): { ok: boolean; output: string };
