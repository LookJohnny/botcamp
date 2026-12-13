import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";

export function invalid(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, message);
}

export function finite(value: unknown, low: number, high: number, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < low || value > high) {
    invalid(`${field} 必须在 ${low} 到 ${high} 之间。`);
  }
  return value;
}

export function integer(value: unknown, low: number, high: number, field: string): number {
  if (!Number.isSafeInteger(value)) invalid(`${field} 需要整数。`);
  return finite(value, low, high, field);
}

export function label(value: unknown, limit = 160): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit || value.includes("\0")) {
    invalid(`请填写不超过 ${limit} 字的有效文本。`);
  }
  return value.trim();
}

export function record(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("请提供有效的对象。");
}

export function keys(value: unknown, allowed: readonly string[]): void {
  record(value);
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid("存在不支持的字段。");
}

// Code-unit order, independent of the server's locale and request order.
export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
