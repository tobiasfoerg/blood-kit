# Testing the kit with Tear

The test suite uses the Rust engines from [Tear v0.4.0](https://github.com/anomalyco/tear/tree/v0.4.0).
Cargo installs them as development dependencies. Run these commands from
the repository root. Add `--offline` after `test` when dependencies are cached.

```sh
GLASS_SEED=42 PBT_SEED=42 cargo test --locked --all-targets
GLASS_SEED=2026 cargo test --locked --tests _sequences -- --nocapture
PBT_SEED=2026 cargo test --locked --test destinations filtered_destination_keeps_original_index
PBT_SEED=2026 cargo test --locked --test preferences independent_host_colors
```

## What runs

The [model adapter](../tests/support/tear.rs) opens fresh state for each of
50 trials per model. The default model seed is 42. Each trial draws 12
actions from the choices available in the current UI. One action may send
several events, such as a press followed by a release. The tests use fixed
frame intervals and serial events on Rune's UI thread. Coverage counts refer
to actions. A short trial or a missing required coverage label fails the test.

| Test target | Model | Checks |
| --- | --- | --- |
| [destinations](../tests/destinations.rs) | `navigation_sequences` | Tab and reverse entry, arrows at both ends, disabled rows, filtering, clearing and activation |
| [search](../tests/search.rs) | `search_sequences` | Typed text, preedit, commit, cancellation, Escape ownership, Clear during composition and focus traversal |
| [choices](../tests/choices.rs) | `picker_sequences` | Pointer and Space opening, selected ID, one checkmark, cancellation, repeated choices, callbacks and focus |
| [transitions](../tests/transitions.rs) | `accessibility_sequences` | Named switch and checkbox nodes, checked and disabled state, keyboard focus, settled border contrast and noncolor marks |
| [preferences](../tests/preferences.rs) | `preference_sequences` | Compare plain Rune and the kit across changes and repeated notifications for appearance, motion, contrast, transparency and differentiation |
| [transitions](../tests/transitions.rs) | `component_sequences` | Switch and dependent checkbox, cancelled presses, Space, rapid reversals, retained values and callback counts |

Two properties run 100 cases each. One activates the only match in a
200-row sidebar and checks the original index. The other supplies independent
accent, focus and selection colors across light/dark and 1×/2× windows.

**Single-result navigation:** filtering preserves the detail page. Tab can
focus the only match while another page is selected. On the pinned Rune
revision, an arrow then selects that match even though focus stays on it.
Further arrows leave the selection unchanged and send no additional callback.

## Reproduce a failure

For model failures, Tear shrinks the sequence and the test prints a
`GLASS_REPLAY` command. Run it against the same revision, test and action
ordering. To exercise the single-result case above:

```sh
GLASS_REPLAY=tpbt1_VFBCVAEBKF0RD4F5daICAAIGAAAAAAACBAAAAADcvKbh cargo test --locked --test destinations navigation_sequences -- --exact --nocapture
```

Replay checks one trace and skips the batch coverage requirements. A
property failure instead prints a `PBT_REPLAY=tpbt2_…` command. Keep
`.tear-failures/` local. Use `--nocapture` on a seeded run to see the
coverage counts. A counterexample can produce several panic messages as
the engine tries shorter traces; the last report includes the reduced case.

These are headless tests. The picker receives a simulated host response
through Rune's popup interface. The search model injects IME events. The
accessibility checks inspect semantic nodes. Native menu tracking, a live
input method, VoiceOver speech and OS preference delivery require separate
native checks. No system settings are written.

Rune handles Escape during preedit before the field's own key handler runs.
The model verifies that committed and marked text survive Escape. Removing
the field's redundant guard alone does not change this observable behavior.
