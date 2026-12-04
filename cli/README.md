# yopass CLI

The `yopass` command-line client, written in Rust. It reads and writes the same messages as the
website. Releases attach it as binaries, built by
[`release.yml`](../.github/workflows/release.yml). It replaced the Go CLI, which is no longer in
the repository.

```bash
cargo build --release      # target/release/yopass
cargo test                 # builds ../server too; add `yarn install` in website/ for OpenPGP.js interop
```

There is no built-in server. `api` and `url` must come from a flag, a `YOPASS_` environment
variable or the config file:

```yaml
# ~/.config/yopass/config.yaml
api: https://api.example.com
url: https://example.com
```

An `api-token` is only sent when it is set the same way as `api` or more specifically (flag, then
environment, then config file), so `--api` for another server does not pick up a configured token.

## How it is tested

`tests/compat.rs` runs the CLI against the real server handler (`../server/examples/testserver.rs`) and
OpenPGP.js, and reads messages written by GnuPG and the Go CLI (`tests/fixtures`).
