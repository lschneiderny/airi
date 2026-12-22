# Interruptions and walking glances (2026-12-18)

Issue 374 makes the user's stops and redirects take effect at once and lets her glance while she walks ([library travel guards attention ADR](../../adr/2026-12-18-library-travel-guards-attention.md)). Library travel guards her gaze itself, so Natural's arbiter no longer refuses an ordinary glance under it, and every walk caps a cursor glance at 1.5 s. A VRM with tracking off now hears the cursor through Natural, as MMD does, and looks at it only while Natural fixates it. The Controls Island shows Stop walking while she walks or a clip holds her walk, separate from Stop clip, and holds still under the pointer so the button can be hit on a moving character. Stop walking and a drag drop the goal in progress, the held goal, the corrective step and an asked wander, and leave her standing until a fresh request, a new wander or a moved cursor walks her. A goal the user asks for replaces the walk in progress without the 3 s dwell.

In the running app on Linux, inside a QA display, on the development MMD import (leg length 9.71 units) and AvatarSample A, with no page or main-process error from the change:

| Check | MMD | VRM |
| --- | --- | --- |
| Ordinary glance mid-walk, cursor ahead of her head | Head 30 to 50° toward it for about 2.1 s, then back along the route before the goal; root speed and planted feet unchanged against a walk without it | Natural fixated the cursor 2.7 to 4.25 s into the walk at full speed (about 400 px/s), head and eyes turned and came back, and she reached her goal |
| Same with cursor attention off | not run | No notice in 411 samples |
| Stop walking mid-walk | Goal gone at the first probe, 0.3 s after the click; settled in 2.5 s; stayed 26 s with the pointer resting on the Island; a fresh request walked her | Goal gone 4 ms after the click; settled in 0.9 s; stayed 24 s; a fresh request walked her |
| Stop walking while a bow holds the walk | The held goal dropped within 0.1 s while the bow played on; Stop clip afterwards started nothing. Stop clip alone released a still-current held walk | not run: VRM clips hold no walk |
| Touch during a bow | The bow ended at once with a touch reaction | not run: VRM touch did not reach the mind until [issue 444](2026-12-19-vrm-touch-through-the-mind.md) |
| Redirect while waving, then again | Each became the goal at once; she braked and turned while the wave finished | Each became the goal within about 100 ms |
| Drag mid-step and release | Goal dropped on the first drag frame; she settled where released and only a later cursor move walked her | Release left her standing with no goal for 22 s with the cursor resting |
| `come_here` while another walk ends | not run | Accepted and replaced the walk to the chat at once; ended only on arrival. From the far side of the display it replaced a walk in progress and ended only on arrival about 850 px later |

A `come_here` whose chat stand spot lies within the host's arrival tolerance (0.25 leg) of where she already stands ends on the next idle frame, which is a genuine arrival, not a dropped request; a director test pins both cases.

Open: the owner has not watched the runs. A VRM `chat-read` glance has no target. A body grab of a walker at full speed often misses, because the stage window passes clicks through until the pointer is over her drawn pixels; the Island grip drags her reliably. When Stop walking appears, the Island's dock grows by one button. Foot contact under these interruptions was measured only on MMD, and the MMD contact gates are issue 406.
