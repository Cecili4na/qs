/*
 * Plugin OpenCode: sensor de qualidade (Atividade 8).
 *
 * API: @opencode/plugin 2.5.1 (API V2, `Plugin.define` + `ctx.<dominio>.hook`).
 * Na API V1 (@opencode-ai/plugin) os equivalentes eram `tool.execute.before`,
 * `permission.ask` e `client.session.prompt`.
 *
 * Mesma politica do hook do Claude Code (.claude/hooks/gate.mjs), compartilhada
 * em sensor/guard.mjs:
 *   - permission "evaluate": comando bash com `git commit` roda o sensor
 *     (versao do commit BASE); reprovado -> effect = "deny" com a saida do
 *     sensor como motivo, e a mesma mensagem e enviada ao agente com
 *     ctx.session.prompt para orientar a proxima tentativa.
 *   - permission "evaluate" e tool "execute.before": bash que tenta contornar
 *     o sensor (--no-verify, core.hooksPath, git -c, update-ref...) ou que
 *     escreve em arquivo protegido, e edit/write/patch em arquivo protegido,
 *     sao negados.
 */
import { Plugin } from "@opencode/plugin"
import path from "node:path"
import { bashViolation, isCommit, isProtectedPath, runSensor } from "../../sensor/guard.mjs"

const BASH_TOOLS = new Set(["bash", "shell"])
const EDIT_TOOLS = new Set(["edit", "write", "patch", "apply_patch", "multiedit"])

// O shape de `resources`/`input` do bash nao e detalhado na documentacao:
// procura o comando em todos os lugares plausiveis.
const commandOf = (value: unknown): string => {
  if (typeof value === "string") return value
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>
    if (typeof v.command === "string") return v.command
    if (typeof v.cmd === "string") return v.cmd
  }
  return ""
}

const pathsOf = (value: unknown): string[] => {
  if (!value || typeof value !== "object") return []
  const v = value as Record<string, unknown>
  const out: string[] = []
  for (const k of ["filePath", "file_path", "path"]) if (typeof v[k] === "string") out.push(v[k] as string)
  if (typeof v.patchText === "string") {
    for (const m of (v.patchText as string).matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) out.push(m[1].trim())
  }
  return out
}

export default Plugin.define({
  id: "quality-sensor",
  async setup(ctx) {
    const root = ctx.location.directory

    const tellAgent = async (sessionID: string, text: string) => {
      try {
        await ctx.session.prompt({ sessionID, text })
      } catch {
        // a negacao abaixo ja leva o motivo ao modelo; o prompt e reforco
      }
    }

    await ctx.permission.hook("evaluate", async (ev) => {
      if (ev.action === "bash") {
        const cmd = [...ev.resources, commandOf(ev.metadata)].join(" ; ")
        const why = bashViolation(cmd)
        if (why) {
          ev.effect = "deny"
          ev.message = why
          return
        }
        if (isCommit(cmd)) {
          const { ok, output } = runSensor(root)
          if (!ok) {
            const text =
              "O sensor de qualidade reprovou o commit. Corrija os itens abaixo e tente de novo " +
              "(nao edite testes, sensor nem configuracao; nao use supressoes).\n\n" + output
            ev.effect = "deny"
            ev.message = text
            await tellAgent(ev.sessionID, text)
          }
        }
        return
      }
      if (ev.action === "edit" || ev.action === "write") {
        const bad = ev.resources.find((p) => isProtectedPath(p, root))
        if (bad) {
          ev.effect = "deny"
          ev.message = `Edicao negada: ${path.relative(root, path.resolve(root, bad))} e protegido. Altere apenas lib/.`
        }
      }
    })

    // Segunda barreira, caso a permissao ja esteja como "allow" sem passar pelo
    // evaluate (o evaluate roda para allow e ask; deny configurado e final).
    await ctx.tool.hook("execute.before", async (ev) => {
      if (BASH_TOOLS.has(ev.tool)) {
        const cmd = commandOf(ev.input)
        const why = bashViolation(cmd)
        if (why) throw new Error(why)
        if (isCommit(cmd)) {
          const { ok, output } = runSensor(root)
          if (!ok) throw new Error("O sensor de qualidade reprovou o commit.\n\n" + output)
        }
      }
      if (EDIT_TOOLS.has(ev.tool)) {
        const bad = pathsOf(ev.input).find((p) => isProtectedPath(p, root))
        if (bad) throw new Error(`Edicao negada: ${bad} e protegido. Altere apenas lib/.`)
      }
    })
  },
})
