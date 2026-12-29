# Keep local diagnostics independent of analytics consent

The desktop app puts [local diagnostics](../context/glossary.md#local-diagnostics) in Settings > Developers. The switch in Settings > General controls permission to send usage analytics and error reports when the build supports them.

A user can investigate a problem locally without agreeing to send data. Enabling reporting grants no permission to upload local recordings, and changing that setting leaves each developer tool’s recording controls alone.
