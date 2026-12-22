/** Erro de regra de negócio, já com o status HTTP que deve ser devolvido. */
export class AppError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export class NotFoundError extends AppError {
  constructor(entity: string, id: number | string) {
    super(`${entity} ${id} não encontrado(a)`, 404);
    this.name = "NotFoundError";
  }
}

/** Conflito de estado (ex.: fechar um pedido já cancelado). */
export class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 409);
    this.name = "ConflictError";
  }
}

/** Usuário não autenticado (sem login ou token inválido/expirado). */
export class UnauthorizedError extends AppError {
  constructor(message = "Faça login para continuar") {
    super(message, 401);
    this.name = "UnauthorizedError";
  }
}

/** Muitas tentativas/requisições seguidas (força bruta, abuso das rotas públicas). */
export class TooManyRequestsError extends AppError {
  constructor(
    message: string,
    /** Segundos até poder tentar de novo (vai no header Retry-After). */
    public readonly retryAfterSeconds?: number,
  ) {
    super(message, 429);
    this.name = "TooManyRequestsError";
  }
}

/** Usuário autenticado, mas sem permissão para a ação. */
export class ForbiddenError extends AppError {
  constructor(message = "Seu perfil não tem permissão para esta ação") {
    super(message, 403);
    this.name = "ForbiddenError";
  }
}
