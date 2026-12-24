#!/usr/bin/env bash
# Hook "Stop": se há mudanças de código que o agente revisor ainda não viu,
# impede o fim da resposta uma vez e pede para rodar o subagente `revisor`
# (e também `seguranca` ou `estilo`, conforme os arquivos que mudaram).
#
# Evita laço infinito de duas formas:
#  - se o Claude já está continuando por causa deste hook (stop_hook_active=true),
#    marca o estado atual como revisado e deixa parar;
#  - guarda uma "impressão digital" (HEAD + diff) do que já foi revisado, e só
#    bloqueia quando ela muda.
set -euo pipefail

input="$(cat)"
cd "${CLAUDE_PROJECT_DIR:-$(pwd)}"
git rev-parse --git-dir >/dev/null 2>&1 || exit 0

state_file="$(git rev-parse --git-dir)/claude-revisor-state"
head="$(git rev-parse HEAD 2>/dev/null || echo none)"

# Só código: ignora Markdown, lockfiles e a própria pasta .claude.
paths=(. ':(exclude)*.md' ':(exclude)**/package-lock.json' ':(exclude).claude/**')

fingerprint() {
  {
    git diff HEAD -- "${paths[@]}"
    git ls-files --others --exclude-standard -z -- "${paths[@]}" | xargs -0 -r sha256sum
  } | sha256sum | cut -d' ' -f1
}

current="$(fingerprint)"

save_state() { printf '%s %s\n' "$head" "$current" >"$state_file"; }

# Primeira vez: o ponto de partida é o HEAD atual.
if [[ ! -f "$state_file" ]]; then
  printf '%s %s\n' "$head" "$(printf '' | sha256sum | cut -d' ' -f1)" >"$state_file"
fi
read -r reviewed_head reviewed_fp <"$state_file"

# Já bloqueou uma vez nesta resposta: considera revisado e deixa parar.
if [[ "$(jq -r '.stop_hook_active // false' <<<"$input")" == "true" ]]; then
  save_state
  exit 0
fi

# Nada mudou desde a última revisão.
if [[ "$reviewed_head" == "$head" && "$reviewed_fp" == "$current" ]]; then
  exit 0
fi

# Há mudanças de código? (commits novos desde a base + árvore de trabalho)
base="$reviewed_head"
git cat-file -e "$base^{commit}" 2>/dev/null || base="$head"
changed="$( {
  git diff --name-only "$base" -- "${paths[@]}"
  git ls-files --others --exclude-standard -- "${paths[@]}"
} | sort -u)"

if [[ -z "$changed" ]]; then
  save_state
  exit 0
fi

files="$(head -n 30 <<<"$changed" | sed 's/^/  - /')"
reason="Há mudanças de código ainda não revisadas (desde ${base:0:7} até a árvore de trabalho):
${files}
Rode agora o subagente \"revisor\" (Agent com subagent_type \"revisor\"; se ele ainda não estiver disponível nesta sessão, use um general-purpose com as instruções de .claude/agents/revisor.md), passando o escopo: git diff ${base:0:7}. Corrija os problemas importantes que ele apontar e, só então, termine a resposta contando ao usuário o que o revisor achou."

# Mudou algo sensível (login, perfis, rotas públicas, dados pessoais/financeiros)? Pede também o agente de segurança.
sensitive="$(grep -E '(src/http/|/users/|/customers/|/public/|/loyalty/|/suppliers/|/cash/|/receivables/|/payables/|db/schema\.ts|app\.ts|auth/|api/client\.ts|TableOrderPage|CatalogPage)' <<<"$changed" | head -n 10 || true)"
if [[ -n "$sensitive" ]]; then
  reason="${reason}
Entre elas há arquivos sensíveis (login, permissões, rotas públicas ou dados pessoais/financeiros):
$(sed 's/^/  - /' <<<"$sensitive")
Rode também o subagente \"seguranca\" em modo auditoria com o mesmo escopo (ou um general-purpose com as instruções de .claude/agents/seguranca.md) e trate os itens críticos e altos."
fi

# Mudou tela ou CSS? Pede também o agente de estilo.
style="$(grep -E '(\.css|/web/src/.*\.tsx|/web/index\.html)$' <<<"$changed" | head -n 10 || true)"
if [[ -n "$style" ]]; then
  reason="${reason}
Entre elas há telas ou CSS:
$(sed 's/^/  - /' <<<"$style")
Rode também o subagente \"estilo\" com o mesmo escopo (ou um general-purpose com as instruções de .claude/agents/estilo.md) e corrija o que ele marcar como quebrado ou desalinhado por causa desta mudança."
fi

jq -n --arg r "$reason" '{decision: "block", reason: $r}'
