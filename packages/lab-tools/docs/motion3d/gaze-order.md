# Gaze-order report

`pnpm lab:motion3d report gaze-order <run directory>` reports whether the eyes, the
head and the chest start a gaze shift in that order. It is a report, not a
gate: it has no band and does not change any verdict. Gate versions 1 and 2 cannot
judge eye order (`gaze.eyeLeadMs` is skipped as `missing-eye-floors`).

- The criterion is displacement order (architecture section 9.1), per
  `gaze-shift` event of 10 degrees or more, in a window that ends at the next
  such event or 1.5 s later. Each signal is a yaw displacement from its value
  at the event, along the sign of the event's yaw: the gaze line (the eyes'
  yaw in the world), the head relative to the chest, and the chest relative to
  the pelvis, plus the eyes' yaw relative to the head. The eyes lead when the
  eyes in the head reach 90 % of their own excursion strictly before the head
  reaches 50 % of its own. The gaze line's 90 % time is printed beside it but
  not judged: past the eye limit, which the report measures and prints, the
  gaze line cannot reach 90 % until the head has carried it. The head leads
  the chest when it reaches 50 % strictly before the chest does. A head or chest whose
  excursion stays under 10 % of the shift's amplitude was not recruited: a
  shift with neither is `eyes-only`, with a head but no chest `no-chest`, and
  both count as ordered when the eyes lead. The criterion share is the ordered
  shifts over all shifts of 10 degrees or more; goal 2 needs 0.90. The report
  prints the eyes-only and no-chest counts, how many shifts of 40 degrees or
  more recruited the head, and how many sustained shifts beyond 25 degrees of
  yaw recruited the chest, so the share cannot be met by nothing moving.
- Reported only, beside the criterion: episodes and onsets from the gate's own
  gaze detector, called read-only: kinematic head turns of at least 0.5 rad/s and 10 degrees inside
  the frozen bands' accepted head-rotation range, with `jointOnset` on the
  fitted head and chest activity floors of the gaze class in `bands-v2.json`.
- The only added parameter is the eye activity floor, declared equal to the
  fitted head floor. Human body capture has no eyes, so no eye floor can be
  fitted. An eye in a saccade moves several times faster than the head, so the
  head's floor is a threshold the eyes cross at saccade onset and never from
  fixational drift.
- Each episode lists the time of the head's peak, the integrated head rotation,
  the eye lead (head onset minus eye onset) and the chest lag (chest onset
  minus head onset) in ms, eye-before-head and head-before-chest (strict), and
  the gate's own non-strict `gaze.orderRate` indicator beside the strict one.
- Shares: (a) eye strictly before head, over episodes in which both have an
  onset; (b) head strictly before chest, likewise; (c) fully ordered, over
  episodes in which the eyes and the head have an onset. A turn whose chest
  never crosses its floor counts as ordered when the eyes lead, and is listed
  as `no-chest`. The count of episodes the accepted range excluded is printed
  beside the shares.
- The blink share counts the `gaze-shift` marker events of 40 degrees or more
  with a `blink:<body|natural>` marker inside their window, which ends at the
  next gaze-shift event or 2 s later, and splits them by the source that closed
  the lids. The scene and the runner record the marker at the onset of the lid
  closure the face shows, `max(1 - Natural's blinkFactor, body lidClose)`.

The command prints one row per shift and per episode and writes
`gaze-order.json` beside the trace. A trace with neither a gaze shift nor a head
turn of 10 degrees or more, or without eye, head, chest or hips columns, is
refused by name with exit 2.
