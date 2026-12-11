# Lesson 10: alerts, event stream, chaos and bad-link switch

**Spec:** `docs/superpowers/specs/2026-12-01-step1-fleet-dashboard-design.md` §2 items 6, 7, 9; §8.2 (chaos), §8.3, §8.3a, §8.5.
**Protocol:** `docs/protocol.md` (`chaos` message, `link.chaos` in the snapshot).

## Decisions (user, 2026-12-09)
- One lesson, not split (about 3–4 h). Build first, questions after; the card carried a teach block.
- Chaos code written by Claude, read by the user.
- One alert per condition; it may fire again only after the condition has been clear for 5 s.

## Claude's calls
- Alert rules in `packages/core/src/alerts.ts` (pure): `alertConditions(health)` = levels now,
  `stepAlerts(alerts, conditions, now)` = fire once, end after 5 s clear, `ackAlert`.
- Link lost = page has no snapshot for 3 s, OR the bridge says not connected, OR heartbeat age over 3 s.
  Text names the layer. Degraded = over 10 % on either layer, not raised on top of link lost.
- Battery: critical (<15 %) replaces low (<30 %). GPS lost = below 3D after the drone had a 3D fix.
- Severity: link lost and battery critical = critical; the rest = warning.
- An alert stays in the list until it is acknowledged AND over. Toasts = unacknowledged, newest 3.
- Event stream: bridge events + page alerts (raised / cleared), newest first, 200 max.
- Bridge chaos (`bridge/skylink_bridge/chaos.py`): drop before counting; a cut keeps the socket
  "alive" (`_last_wire_rx`) so the 5 s silence reconnect does not fire. Each message sets the whole switch.
- Page bad-link switch: `LossySource` wraps the real source; drops one drone's snapshots and events
  (never command answers). Its settings live in the store (`screenChaos`).
- The detail panel shows both rows: drone → bridge (chaos) and bridge → this page (LossySource),
  so both layers can be shown live.

## Tests
- core: `alerts.test.ts` (18), `lossy-source.test.ts` (5). web: `store.test.ts` events/alerts (7).
- bridge: `test_chaos.py` + link (drop counted as loss, cut doesn't reconnect, real silence does),
  intake, main, snapshot, table. Totals: core 130, web 64, bridge 225.

## Live check (2026-12-09, drone 3)
- Drop 30 % (drone → bridge): bridge loss ~30 %, "link degraded" alert.
- Cut 10 s (drone → bridge): "link lost: no heartbeat for 3 s", no reconnect; after the cut the
  seq jump shows as one big loss (90 %), then clears.
- Cut 10 s (bridge → page): "link lost: no data on this page for 3 s". Drop 30 % (page): page loss ~30 %.
- Found live: a TopBar selector that built a new array each read made React render forever. Fixed.
