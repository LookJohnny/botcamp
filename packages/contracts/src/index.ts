export type PackageLayer = "app" | "service" | "package";

export type RuntimeTarget = "browser" | "node" | "universal";

export type ContractLifecycle = "scaffold" | "frozen";

export interface PackageBoundaryDescriptor {
  readonly name: `@botcamp/${string}`;
  readonly layer: PackageLayer;
  readonly runtimeTarget: RuntimeTarget;
  readonly contractLifecycle: ContractLifecycle;
  readonly responsibility: string;
}

export function definePackageBoundary<const T extends PackageBoundaryDescriptor>(
  descriptor: T,
): Readonly<T> {
  return Object.freeze({ ...descriptor });
}

export const CONTRACTS_PACKAGE = definePackageBoundary({
  name: "@botcamp/contracts",
  layer: "package",
  runtimeTarget: "universal",
  contractLifecycle: "scaffold",
  responsibility:
    "Shared schemas, /v1 API contracts, event envelopes, and error codes (frozen in G0-04 and G0-07).",
});
