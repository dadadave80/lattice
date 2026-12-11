# 0035. Generate the frontend ABI from the installed selectors

- **Status** Proposed for acceptance with this change
- **Date** 2026-12-11

## Context

A cut can install a subset of a facet or replace a selector with a different implementation.
A frontend needs the effective contract interface, including return types, tuple fields,
indexed event parameters and custom errors.

## Options considered

1. Join the final routing table to the concrete proxy and facet artifacts. This captures both routing and decoding metadata.
2. Combine every facet ABI. This exposes absent selectors and cannot resolve competing implementations.
3. Maintain an aggregate Solidity interface per deployment. Each cut would require a second manual interface change.

## Decision

Generate one literal TypeScript ABI for a concrete composition. Use actual recipe deployments in
the local EVM or verify a deployed diamond at a specified block. Select each function from the artifact
of the facet that owns its selector, then add the proxy's direct entries. Include event and error
declarations from those artifacts as decoding candidates.

## Consequences

The frontend uses one import and one diamond address. The generator adds no deployed code or gas.
After an upgrade, generate a new module and retain the previous revision for historical decoding.
A verified deployment export depends on the RPC's block history and the exact compiler artifacts.

## Confirmation

`make diamond-abi-check` compares generated selectors with local diamonds, exercises calls and
decoding, and tests the snapshot verifier and TypeScript consumer.

## References

[Issue #372 and the design comparison](https://github.com/dadadave80/lattice/issues/372)
