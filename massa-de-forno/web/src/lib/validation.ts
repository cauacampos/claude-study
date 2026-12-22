/** As mesmas regras da API (src/modules/users/users.service.ts), para avisar antes de enviar. */
export const USERNAME_RULE = /^[a-z0-9._-]{3,30}$/;

export function normalizeUsername(v: string) {
  return v.trim().toLowerCase();
}

export function usernameError(v: string) {
  if (!v) return "Informe o usuário";
  if (!USERNAME_RULE.test(normalizeUsername(v)))
    return "Use de 3 a 30 letras minúsculas, números, ponto, hífen ou _ (sem espaço nem acento)";
  return null;
}

export function passwordError(v: string, confirm?: string) {
  if (v.length < 6) return "A senha precisa ter ao menos 6 caracteres";
  if (confirm !== undefined && v !== confirm) return "As senhas não conferem";
  return null;
}

/** Dica das observações do cliente; mesmo texto da API (CUSTOMER_NOTES_HINT). */
export const CUSTOMER_NOTES_HINT = "Não anote dados de saúde aqui; alergias vão na observação do pedido.";
