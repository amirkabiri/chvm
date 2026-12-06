export class Revision {
  private constructor(private readonly value: string) {}
  static parse(raw: unknown): Revision {
    if (typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw)) throw Error('bad revision');
    return new Revision(raw);
  }
  text(): string { return this.value; }
}
export class CatalogLabel {
  private constructor(private readonly value: string) {}
  static parse(raw: unknown): CatalogLabel {
    if (typeof raw !== 'string' || !/^[0-9]+(\.[0-9]+){3}$/.test(raw)) throw Error('bad label');
    return new CatalogLabel(raw);
  }
  label(): string { return this.value; }
}
export class Managed {
  private constructor(private readonly provider: 'snapshot') {}
  static snapshot(): Managed { return new Managed('snapshot'); }
  kind(): string { return this.provider; }
}
export class Observed {
  constructor(readonly provider: 'system') {}
}
export function locate(revision: Revision, capability: Managed): string {
  return capability.kind() + ':' + revision.text();
}
export type Provider = { kind: 'snapshot' } | { kind: 'system' };
function unhandled(value: never): never { throw Error(String(value)); }
export function describe(provider: Provider): string {
  switch (provider.kind) {
    case 'snapshot': return 'managed';
    case 'system': return 'observed';
  }
  return unhandled(provider);
}
