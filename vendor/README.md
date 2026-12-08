# Private build-tool compatibility packages

These packages contain owned adapter code, **not** renamed copies of vulnerable
tar7/glob7. Their dependencies are real npm `tar@8.1.5`, `glob@14.0.6` and
`minimatch@11.0.11` aliases. npm audit must inspect these dependencies normally.

- `tar-compat`: node-gyp12's `extract({file,...})` Promise and
  `extract({...})` Writable calls. Network streams are spooled with backpressure
  into a fresh private temporary file, capped at 32 MiB / 120 seconds of input.
  Patched tar8 reads the file; its filter caps expansion at 256 MiB / 20,000
  entries and preserves the caller's header filter. Path preservation is disabled.
  This is not a preemptive CPU sandbox or an extraction wall-clock guarantee.
  Success, source errors, overflow and corrupt archives close/remove spool files.
- `glob-compat`: asar3 and rimraf2/3's callable callbacks, `.glob` promisification,
  `.sync`, and `.hasMagic`. It preserves default English sorting, no-match and
  `nonull` brace expansion behavior over patched glob14. It deliberately rejects
  unsupported constructor/event-emitter, sync-via-callback, withFileTypes,
  noprocess and nounique modes instead of pretending to implement glob7's full API.
  These modes are not used by the locked consumers.

The global glob override only targets versions below 8; node-gyp alone receives
the tar adapter. App-builder-lib and the existing verified-header provisioner use
tar8 directly. Application production dependencies and settings are unchanged.

## Reproducible delivery

Nested relative `file:` overrides were not portable/valid in tested npm: some
resolved against consumer directories and npm ls reported invalid links. Final
overrides therefore use immutable commit-SHA URLs for tiny packed archives in
**this same existing public repository**. The npm lock pins their SHA512
integrity; tests compare every installed adapter source/manifest with the
human-readable source here. No npm account, package publication, new hosting,
release or paid service is required. The archive commit remains in main history.

To update an adapter, edit its source and tests, increment its private version,
run `npm pack ./vendor/<name>-compat --pack-destination vendor --ignore-scripts`,
commit/push the reviewed source and archive, then set the override URL to that
exact commit. Regenerate the lock and run clean npm ci, npm ls, full/prod audits,
all regression checks and existing Windows native/package/installed smoke CI.
Do not substitute a branch URL, skip integrity checks or add audit exclusions.
Changing repository visibility or deleting history requires replacing the raw
archive URLs with an authenticated/retained delivery mechanism first.

These bridges are intentionally limited to the locked consumers. Parent upgrades
must review new API use; remove the bridges when upstream adopts patched APIs.
