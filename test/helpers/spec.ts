/**
 * The interface spec embedded in the real contract wasm, with two tools:
 * `conforms` checks a value against a spec type, and `sample` builds valid
 * values of a spec type. Both throw on spec features they do not support, so
 * nothing is skipped silently.
 */
import { readFileSync } from "node:fs";
import { Address, contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { expect } from "vitest";
import { contractId, keypair } from "./fixtures.js";

type ScVal = xdr.ScVal;
export type TypeDef = xdr.ScSpecTypeDef;

export const WASM = new Uint8Array(
  readFileSync(new URL("../fixtures/stellarsafe_treasury.wasm", import.meta.url)),
);
export const spec = contract.Spec.fromWasm(WASM);

/** A user-defined type, normalized. */
type Udt =
  | { kind: "struct"; name: string; fields: { name: string; type: TypeDef }[] }
  | { kind: "union"; name: string; cases: { name: string; types: readonly TypeDef[] }[] }
  | { kind: "enum"; name: string; cases: { name: string; value: number }[] };

export const udts = new Map<string, Udt>();
export const events = new Map<string, { name: string; type: TypeDef; topic: boolean }[]>();
for (const e of spec.entries) {
  switch (e.type) {
    case "scSpecEntryUdtStructV0": {
      const name = e.udtStructV0.name.toString();
      const fields = e.udtStructV0.fields.map((f) => ({ name: f.name.toString(), type: f.type }));
      udts.set(name, { kind: "struct", name, fields });
      break;
    }
    case "scSpecEntryUdtUnionV0": {
      const name = e.udtUnionV0.name.toString();
      const cases = e.udtUnionV0.cases.map((c) =>
        c.type === "scSpecUdtUnionCaseVoidV0"
          ? { name: c.voidCase.name.toString(), types: [] }
          : { name: c.tupleCase.name.toString(), types: c.tupleCase.type },
      );
      udts.set(name, { kind: "union", name, cases });
      break;
    }
    case "scSpecEntryUdtEnumV0": {
      const name = e.udtEnumV0.name.toString();
      const cases = e.udtEnumV0.cases.map((c) => ({ name: c.name.toString(), value: c.value }));
      udts.set(name, { kind: "enum", name, cases });
      break;
    }
    case "scSpecEntryEventV0": {
      expect(e.eventV0.prefixTopics).toHaveLength(1);
      events.set(
        String(e.eventV0.prefixTopics[0]),
        e.eventV0.params.map((p) => ({
          name: p.name.toString(),
          type: p.type,
          topic: JSON.stringify(p.location).includes("topic"),
        })),
      );
      break;
    }
    case "scSpecEntryFunctionV0":
    case "scSpecEntryUdtErrorEnumV0":
      break;
    default:
      throw new Error(`unsupported spec entry ${(e as { type: string }).type}`);
  }
}

const PRIMITIVES: Partial<Record<TypeDef["type"], ScVal["type"]>> = {
  scSpecTypeAddress: "scvAddress",
  scSpecTypeU32: "scvU32",
  scSpecTypeU64: "scvU64",
  scSpecTypeI128: "scvI128",
  scSpecTypeBool: "scvBool",
  scSpecTypeString: "scvString",
  scSpecTypeBytesN: "scvBytes",
};

export function udt(name: string): Udt {
  const found = udts.get(name);
  if (!found) throw new Error(`spec has no type ${name}`);
  return found;
}

const symbol = (v: ScVal | undefined) => (v?.type === "scvSymbol" ? v.sym.toString() : "?");

/** Assert `val` is a valid encoding of spec type `type`, recursively. */
export function conforms(val: ScVal, type: TypeDef, path: string): void {
  const primitive = PRIMITIVES[type.type];
  if (primitive) {
    expect(val.type, path).toBe(primitive);
    if (type.type === "scSpecTypeBytesN" && val.type === "scvBytes") {
      expect(val.bytes.value.length, path).toBe(type.bytesN.n);
    }
    return;
  }
  switch (type.type) {
    case "scSpecTypeVoid":
      expect(val.type, path).toBe("scvVoid");
      return;
    case "scSpecTypeOption":
      if (val.type !== "scvVoid") conforms(val, type.option.valueType, path);
      return;
    case "scSpecTypeVec":
      if (val.type !== "scvVec") throw new Error(`${path}: expected a vec, got ${val.type}`);
      (val.vec ?? []).forEach((v, i) => {
        conforms(v, type.vec.elementType, `${path}[${i}]`);
      });
      return;
    case "scSpecTypeMap": {
      if (val.type !== "scvMap") throw new Error(`${path}: expected a map, got ${val.type}`);
      const keys = (val.map ?? []).map((e) => Buffer.from(e.key.toXdr()).toString("hex"));
      expect(keys, `${path}: keys must be unique and in host order`).toEqual(
        [...new Set(keys)].sort(),
      );
      for (const e of val.map ?? []) {
        conforms(e.key, type.map.keyType, `${path}.<key>`);
        conforms(e.val, type.map.valueType, `${path}.<value>`);
      }
      return;
    }
    case "scSpecTypeUdt": {
      const t = udt(type.udt.name.toString());
      if (t.kind === "enum") {
        expect(val.type, path).toBe("scvU32");
        expect(t.cases.map((c) => c.value)).toContain(val.type === "scvU32" ? val.u32 : -1);
        return;
      }
      if (t.kind === "struct") {
        if (val.type !== "scvMap") throw new Error(`${path}: expected a struct, got ${val.type}`);
        const entries = val.map ?? [];
        expect(
          entries.map((e) => symbol(e.key)),
          `${path} fields`,
        ).toEqual(t.fields.map((f) => f.name).sort());
        for (const f of t.fields) {
          const entry = entries.find((e) => symbol(e.key) === f.name);
          conforms(entry?.val as ScVal, f.type, `${path}.${f.name}`);
        }
        return;
      }
      if (val.type !== "scvVec") throw new Error(`${path}: expected an enum, got ${val.type}`);
      const [tag, ...rest] = val.vec ?? [];
      const c = t.cases.find((x) => x.name === symbol(tag));
      if (!c) throw new Error(`${path}: ${t.name} has no variant ${symbol(tag)}`);
      expect(rest.length, `${path}.${c.name} fields`).toBe(c.types.length);
      c.types.forEach((ty, i) => {
        conforms(rest[i] as ScVal, ty, `${path}.${c.name}[${i}]`);
      });
      return;
    }
    default:
      throw new Error(`unsupported spec type ${type.type} at ${path}`);
  }
}

const struct = (fields: { name: string; val: ScVal }[]): ScVal =>
  xdr.ScVal.scvMap(
    [...fields]
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .map((f) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(f.name), val: f.val })),
  );

let counter = 0;

/**
 * Values of a spec type that together use every enum variant and both states
 * of every option. Numbers are distinct, so swapped fields are noticed.
 */
export function samples(type: TypeDef): ScVal[] {
  counter += 1;
  const n = counter;
  switch (type.type) {
    case "scSpecTypeVoid":
      return [xdr.ScVal.scvVoid()];
    case "scSpecTypeAddress":
      return [
        Address.fromString(n % 2 ? contractId(n % 256) : keypair(n % 256).publicKey()).toScVal(),
      ];
    case "scSpecTypeU32":
      return [xdr.ScVal.scvU32(n)];
    case "scSpecTypeU64":
      return [xdr.ScVal.scvU64(BigInt(n))];
    case "scSpecTypeI128":
      return [nativeToScVal(BigInt(n), { type: "i128" })];
    case "scSpecTypeBool":
      return [xdr.ScVal.scvBool(true), xdr.ScVal.scvBool(false)];
    case "scSpecTypeString":
      return [xdr.ScVal.scvString(`text ${n}`)];
    case "scSpecTypeBytesN":
      return [xdr.ScVal.scvBytes(new Uint8Array(type.bytesN.n).fill(n % 256))];
    case "scSpecTypeOption":
      return [...samples(type.option.valueType), xdr.ScVal.scvVoid()];
    case "scSpecTypeVec":
      return [xdr.ScVal.scvVec(samples(type.vec.elementType)), xdr.ScVal.scvVec([])];
    case "scSpecTypeMap":
      return samples(type.map.valueType).map((val) =>
        xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: samples(type.map.keyType)[0] as ScVal, val })]),
      );
    case "scSpecTypeUdt": {
      const t = udt(type.udt.name.toString());
      switch (t.kind) {
        case "enum":
          return t.cases.map((c) => xdr.ScVal.scvU32(c.value));
        case "struct":
          return combine(t.fields.map((f) => f.type)).map((vals) =>
            struct(t.fields.map((f, i) => ({ name: f.name, val: vals[i] as ScVal }))),
          );
        case "union":
          return t.cases.flatMap((c) =>
            combine(c.types).map((vals) => {
              // The one u32 with a restricted range: a role mask.
              if (/^(Add|Update)Member$/.test(c.name)) vals[1] = xdr.ScVal.scvU32((n % 15) + 1);
              return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(c.name), ...vals]);
            }),
          );
      }
    }
  }
  throw new Error(`unsupported spec type ${type.type}`);
}

/** Enough rows to use each sample of every column at least once. */
function combine(types: readonly TypeDef[]): ScVal[][] {
  const columns = types.map((t) => samples(t));
  const rows = Math.max(1, ...columns.map((c) => c.length));
  return Array.from({ length: rows }, (_, r) => columns.map((c) => c[r % c.length] as ScVal));
}

/** Sample emissions of an event as the host writes them: `None` fields are left out. */
export function sampleEvents(name: string): { topics: ScVal[]; value: ScVal; none: string[] }[] {
  const params = events.get(name);
  if (!params) throw new Error(`spec has no event ${name}`);
  return combine(params.map((p) => p.type)).map((vals) => {
    const all = params.map((p, i) => ({ ...p, val: vals[i] as ScVal }));
    const data = all.filter((p) => !p.topic);
    const isNone = (p: { val: ScVal }) => p.val.type === "scvVoid";
    return {
      topics: [xdr.ScVal.scvSymbol(name), ...all.filter((p) => p.topic).map((p) => p.val)],
      value: struct(data.filter((p) => !isNone(p))),
      none: data.filter(isNone).map((p) => p.name),
    };
  });
}

/** Return type of a contract function, without its `Result`. */
export function okType(fn: string): TypeDef {
  const out = spec.getFunc(fn).outputs[0];
  if (!out) throw new Error(`${fn} has no output`);
  return out.type === "scSpecTypeResult" ? out.result.okType : out;
}
