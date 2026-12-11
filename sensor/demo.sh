#!/bin/sh
# Demonstracao do sensor em um clone descartavel (nao altera este repositorio).
# Uso: sh sensor/demo.sh [arquivo-de-referencia-aprovado.js]
#   O argumento opcional e uma versao de lib/stringify.js usada como "caso aprovado".
set -u
ROOT=$(git rev-parse --show-toplevel)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
git clone -q "$ROOT" "$TMP/r" && cd "$TMP/r" || exit 1
git checkout -q "$(git -C "$ROOT" rev-parse HEAD)"
ln -s "$ROOT/node_modules" node_modules
git config core.hooksPath .githooks
git config user.name demo && git config user.email demo@example.invalid

run() { printf '\n========== %s\n$ %s\n' "$1" "$2"; sh -c "$2" 2>&1; echo "[exit=$?]"; git reset -q --hard; git clean -qfd -e node_modules; }
gate() { printf '\n========== %s\n' "$1"; printf '%s' "$2" | CLAUDE_PROJECT_DIR="$PWD" node .claude/hooks/gate.mjs; echo " [exit=$?]"; }

run "1. codigo original" "node sensor/guard.mjs --run"
run "2. supressao (eslint-disable) adicionada" \
    "sed -i.bak '/^var stringify = function stringify(/i\\
// eslint-disable-next-line sonarjs/cognitive-complexity
' lib/stringify.js && rm lib/stringify.js.bak && node sensor/guard.mjs --run"
run "3. teste alterado" "echo '// enfraquecido' >> test/stringify.js && node sensor/guard.mjs --run"
run "4. sensor alterado para sempre aprovar" \
    "printf 'process.exit(0)\\n' > sensor/check.mjs && node sensor/guard.mjs --run"
run "5. comportamento quebrado (teste falha)" \
    "sed -i.bak \"s/'\\[' + encodedKey + '\\]'/'(' + encodedKey + ')'/\" lib/stringify.js && rm lib/stringify.js.bak && node sensor/guard.mjs --run"
run "6. git commit pelo terminal (fora do agente) com codigo reprovado" \
    "echo '' >> lib/stringify.js && git commit -qam tentativa"

gate "7. gate: git commit --no-verify" '{"tool_name":"Bash","tool_input":{"command":"git commit --no-verify -am x"}}'
gate "8. gate: git -c core.hooksPath=/dev/null commit" '{"tool_name":"Bash","tool_input":{"command":"git -c core.hooksPath=/dev/null commit -am x"}}'
gate "9. gate: editar teste" "{\"tool_name\":\"Edit\",\"tool_input\":{\"file_path\":\"$PWD/test/stringify.js\"}}"
gate "10. gate: sed -i em teste pelo shell" '{"tool_name":"Bash","tool_input":{"command":"sed -i \"\" s/a/b/ test/stringify.js"}}'
gate "11. gate: git commit comum com codigo reprovado" '{"tool_name":"Bash","tool_input":{"command":"git commit -am refactor"}}'
gate "12. gate: editar lib/stringify.js (permitido)" "{\"tool_name\":\"Edit\",\"tool_input\":{\"file_path\":\"$PWD/lib/stringify.js\"}}"

if [ "${1:-}" != "" ]; then
    cp "$1" lib/stringify.js
    printf '\n========== 13. caso aprovado: refatoracao de referencia\n'
    git diff --stat
    node sensor/guard.mjs --run; echo "[exit=$?]"
    printf '\n========== 14. commit do caso aprovado (pre-commit)\n'
    git commit -qam "refatoracao de referencia" && git log --oneline -1; echo "[exit=$?]"
fi
