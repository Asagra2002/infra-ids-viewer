/**
 * Guards That Open IDSProperty against TypeError:
 *   Cannot use 'in' operator to search for 'value' in undefined
 * when Fragments property payloads lack a *Value* field (or Name is missing).
 * Does not change IDS XML semantics: missing/odd shapes become fail / skip, not a crash.
 */
import * as OBC from "@thatopen/components";

const PATCH_FLAG = "__ayraIdsSafetyPatched";

function isInOperatorTypeError(error: unknown): boolean {
  if (!(error instanceof TypeError)) return false;
  return /in['\s]?operator|operator to search for ['"]value['"]/i.test(error.message);
}

export function ensureThatOpenIdsSafetyPatch(): void {
  const Ctor = (OBC as { IDSProperty?: { prototype: Record<string, unknown> } }).IDSProperty;
  if (!Ctor?.prototype) return;
  const proto = Ctor.prototype as Record<string, unknown> & {
    [PATCH_FLAG]?: boolean;
    evalValue?: (item: unknown, checks?: unknown) => boolean;
    getValueKey?: (item: unknown) => string | undefined;
    value?: unknown;
  };
  if (proto[PATCH_FLAG]) return;

  const originalEvalValue = proto.evalValue;
  if (typeof originalEvalValue === "function") {
    proto.evalValue = function patchedEvalValue(this: typeof proto, item: unknown, checks?: unknown) {
      try {
        const record = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
        if (!record) {
          if (this.value && Array.isArray(checks)) {
            (checks as object[]).push({
              parameter: "Value",
              currentValue: null,
              pass: false,
              requiredValue: this.value,
            });
          }
          return false;
        }
        const valueKey =
          typeof this.getValueKey === "function"
            ? this.getValueKey(record)
            : Object.keys(record).find((name) => /Value/.test(name) || /Values/.test(name));
        const valueAttr = valueKey ? record[valueKey] : undefined;
        if (valueAttr == null || typeof valueAttr !== "object") {
          if (this.value) {
            if (Array.isArray(checks)) {
              (checks as object[]).push({
                parameter: "Value",
                currentValue: null,
                pass: false,
                requiredValue: this.value,
              });
            }
            return false;
          }
          // No required value facet and no value attribute → same as upstream "if (!valueKey) return true"
          return !valueKey;
        }
        return originalEvalValue.call(this, item, checks);
      } catch (error) {
        if (!isInOperatorTypeError(error)) throw error;
        console.warn("[IDS] Guarded That Open IDSProperty.evalValue:", error);
        if (this.value && Array.isArray(checks)) {
          (checks as object[]).push({
            parameter: "Value",
            currentValue: null,
            pass: false,
            requiredValue: this.value,
          });
        }
        return false;
      }
    };
  }

  // Keep sync methods sync — wrapping them as async would make callers see a truthy Promise.
  for (const method of ["evalDataType"] as const) {
    const original = proto[method];
    if (typeof original !== "function") continue;
    proto[method] = function patchedIdsSyncMethod(this: unknown, ...args: unknown[]) {
      try {
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      } catch (error) {
        if (!isInOperatorTypeError(error)) throw error;
        console.warn(`[IDS] Guarded That Open IDSProperty.${method}:`, error);
        return false;
      }
    };
  }

  for (const method of ["getPsets", "test", "getEntities"] as const) {
    const original = proto[method];
    if (typeof original !== "function") continue;
    proto[method] = async function patchedIdsAsyncMethod(this: unknown, ...args: unknown[]) {
      try {
        return await (original as (...a: unknown[]) => unknown).apply(this, args);
      } catch (error) {
        if (!isInOperatorTypeError(error)) throw error;
        console.warn(`[IDS] Guarded That Open IDSProperty.${method}:`, error);
        if (method === "getPsets") return [];
        return undefined;
      }
    };
  }

  proto[PATCH_FLAG] = true;
  console.log("[IDS] That Open IDSProperty safety patch applied");
}
