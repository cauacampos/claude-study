import { z } from "zod";

/** Valida `data` com o schema; em caso de erro o middleware devolve 400. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  return schema.parse(data);
}

/** Converte o parâmetro `:id` da rota em número inteiro positivo. */
export const idParam = z.coerce.number().int().positive();

export const dateOnly = z.iso.date(); // YYYY-MM-DD
export const cents = z.number().int().nonnegative();
export const positiveCents = z.number().int().positive();
