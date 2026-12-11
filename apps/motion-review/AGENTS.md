# Motion review site

- The page and the server talk over plain HTTP `fetch`. This overrides the root rule "Use `@moeru/eventa` for all IPC, RPC, and cross-process events" for the page's requests to the server only, as the [generated motion spec](https://github.com/lschneiderny/airi/issues/174) states. The pose Workers use eventa.
- Keep `MotionPlayer` to `load` and `pose`. A seek, a loop, or a pause is a time the caller passes to `pose`, and the hidden body parts are its second argument. Neither is a new method.
