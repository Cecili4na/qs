#!/usr/bin/env node
/*
 * Hook PreToolUse do Claude Code (equivalente ao plugin do OpenCode).
 * - Edit/Write/MultiEdit/NotebookEdit em arquivo protegido -> nega.
 * - Bash com tentativa de contornar o sensor -> nega.
 * - Bash com `git commit` -> roda o sensor (versao BASE); reprovado -> nega e
 *   devolve a mensagem do sensor ao agente.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const input = JSON.parse(readFileSync(0, 'utf8'));
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd;
const deny = (reason) => {
    process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
    }));
    process.exit(0);
};

// Falha fechada: se a politica nao carregar, nega (exit 2 bloqueia no Claude Code).
let guard;
try {
    guard = await import(path.join(root, 'sensor/guard.mjs'));
} catch (e) {
    process.stderr.write(`gate: nao foi possivel carregar sensor/guard.mjs (${e.message}); acao negada.`);
    process.exit(2);
}
const { isProtectedPath, bashViolation, isCommit, runSensor } = guard;

const tool = input.tool_name;
const args = input.tool_input || {};

if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const p = args.file_path || args.notebook_path;
    if (p && isProtectedPath(p, root)) {
        deny(`Edicao negada: ${path.relative(root, path.resolve(root, p))} e protegido (testes, configuracao, hooks ou o sensor). Altere apenas arquivos em lib/.`);
    }
    process.exit(0);
}

if (tool === 'Bash') {
    const cmd = String(args.command || '');
    const why = bashViolation(cmd);
    if (why) deny(why);
    if (isCommit(cmd)) {
        const { ok, output } = runSensor(root);
        if (!ok) deny(`O sensor de qualidade reprovou o commit. Corrija os itens abaixo e tente de novo (nao edite testes, sensor nem configuracao; nao use supressoes).\n\n${output}`);
    }
}
process.exit(0);
