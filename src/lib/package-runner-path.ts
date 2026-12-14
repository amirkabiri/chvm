/** Match the package-runner placements that chvm upgrade cannot own. */
export function isTemporaryPackageRunnerPath(...paths: string[]): boolean {
  return paths.some(path =>
    path
      .split(/[\\/]/)
      .some(segment => /^(_npx|dlx|dlx-.*|xfs-.*)$/i.test(segment))
  );
}
