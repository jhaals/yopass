# How to contribute to Yopass

First of all, thank you for taking the time to contribute to Yopass! 🎉

## Getting Started

### Prerequisites

**Backend Development (Rust):**
- Rust via [rustup](https://rustup.rs), which installs the toolchain pinned in `rust-toolchain.toml`
- Valkey, Redis or Memcached for storage
- Git

**Frontend Development (React/TypeScript):**
- Node.js 24 (the version used by CI)
- Yarn package manager
- Modern browser for testing

### Local Development Setup

1. **Clone the repository:**
   ```bash
   git clone https://github.com/jhaals/yopass.git
   cd yopass
   ```

2. **Backend setup:**
   ```bash
   # Start Valkey (for development)
   docker run -d -p 6379:6379 valkey/valkey

   # Run the server
   cd server/
   cargo run -- --database=redis --redis=redis://localhost:6379/0
   ```

3. **Frontend setup:**
   ```bash
   cd website/
   yarn install --frozen-lockfile
   yarn dev  # Starts development server on http://localhost:3000
   ```

## Development Workflow

### Code Quality & Linting

We maintain high code quality standards with automated linting and formatting:

**Frontend (TypeScript/React):**
```bash
cd website/

# Lint and check formatting
yarn lint

# Auto-fix linting issues and format code
yarn format

# Type checking
yarn build  # Includes TypeScript compilation
```

**Backend (Rust):** run in `server/` and `cli/`.
```bash
# Format code
cargo fmt

# Lint; CI fails on warnings
cargo clippy --all-targets -- -D warnings
```

### Code Style Guidelines

**Frontend:**
- Use function declarations instead of arrow functions (`function foo() {}` not `const foo = () => {}`)
- TypeScript strict mode enabled
- Prettier for code formatting
- ESLint for code quality
- No React.FC usage - prefer function declarations

**Backend:**
- Standard Rust formatting with `rustfmt`
- No Clippy warnings, and no `unsafe`
- Use meaningful variable and function names
- Include comprehensive error handling

### Testing

Testing is mandatory for all contributions. We use a hybrid testing approach:

**Frontend Testing:**
```bash
cd website/

# Install browser binaries once
yarn playwright install

# Unit tests and browser tests
yarn test

# Run either suite separately
yarn test:unit
yarn test:e2e

# Unit coverage across all application source, including untested files
yarn test:coverage

```

Website coverage reports are written to `website/coverage/` (open `index.html`).
They measure Vitest unit tests only; Playwright browser coverage is not included.
Use the per-file report to identify missing behavior tests rather than treating
the overall percentage as a measure of browser-test coverage.

**Backend Testing:**
```bash
cd server/

# Run all tests against the in-memory database
cargo test

# Include the database integration tests
REDIS_URL=redis://localhost:6379/0 MEMCACHED=localhost:11211 cargo test

# Run one suite
cargo test --test secrets
```

Database tests skip when their environment variables are absent. The full
setup, including Valkey, Sentinel and TLS, is in [server/README.md](server/README.md#tests);
the CLI's tests are described in [cli/README.md](cli/README.md).

**Test Requirements:**
- **Unit tests** for all utility functions and business logic
- **Integration tests** for API endpoints
- **End-to-end tests** for complete user workflows
- **100% coverage** required for security-critical functions (crypto, random generation)
- **95%+ coverage** target for API layers

## I found a bug

Please submit an issue with a detailed description and as much relevant information as possible:

**For Backend Issues:**
- Yopass version
- Operating system
- Database backend (Valkey/Redis/Memcached version)
- Server configuration
- Log output (if available)

**For Frontend Issues:**
- Browser name and version
- Operating system
- Console errors (F12 Developer Tools)
- Steps to reproduce
- Expected vs actual behavior

**Security Issues:**
Please report security vulnerabilities privately by emailing the maintainers rather than opening a public issue.

## Pull Requests and Features

### Before Submitting

1. **Discuss larger changes** in an issue before implementing
2. **Smaller tweaks** and bug fixes don't need prior discussion
3. **Check existing issues** to avoid duplicate work
4. **Follow the code style** outlined above

### PR Requirements

- [ ] **Tests included** - All changes must have appropriate tests
- [ ] **Linting passes** - `yarn lint` (frontend) and `cargo clippy --all-targets -- -D warnings` (backend)
- [ ] **Tests pass** - Both unit and integration tests
- [ ] **Documentation updated** - Update relevant docs if needed
- [ ] **Security reviewed** - Consider security implications of changes

### PR Description Template

```markdown
## Description
Brief description of changes and why they're needed.

## Type of Change
- [ ] Bug fix
- [ ] New feature
- [ ] Breaking change
- [ ] Documentation update

## Testing
- [ ] Unit tests added/updated
- [ ] Integration tests added/updated
- [ ] E2E tests added/updated
- [ ] Manual testing completed

## Security Considerations
Describe any security implications and how they've been addressed.

## Checklist
- [ ] Code follows project style guidelines
- [ ] Self-review completed
- [ ] Tests pass locally
- [ ] Documentation updated
```

### Commit Message Guidelines

Use clear, descriptive commit messages:

```bash
# Good examples
Add streaming upload support for large files
Fix one-time secret enforcement in upload flow
Update README with new deployment options

# Avoid
Fix bug
Update code
WIP
```

## Development Guidelines

### Frontend Architecture

The application lives in `website/src`:

- `app/`: routes and the application shell.
- `features/`: creation, retrieval, requests, receipts, and help.
- `shared/components/`: reusable UI components.
- `shared/context/`: providers and their context objects.
- `shared/hooks/`: React hooks that consume context or manage component state.
- `shared/lib/`: API access, configuration parsing, crypto, and local persistence.
- `shared/locales/`: translations; `yarn check:locales` checks their keys.

Unit tests sit beside the code they test. Browser tests live in `website/tests`.
Configuration validation belongs in `shared/lib/config.ts`; the provider owns
loading it. API helpers return `{ data, status, message }`: callers must check
`data` before treating a response as successful, including HTTP 200 responses.
Local request persistence errors propagate because losing a private key would
make a request unrecoverable. Writes that only record a state the server already
reported (fulfilled, collected, revoked) log and continue instead.

### Browser storage security

Secret-request history persists private keys, management tokens and the key to a
request's label and note unencrypted in `localStorage` so requests can be collected after a browser restart. Receipt
history persists bearer tokens that grant access to receipt status, but never the
created secret's plaintext, decryption key, or link. Same-origin JavaScript
(including an injected script) and access to the browser profile can expose these
stored credentials. This behavior predates the shared storage helper; it is a real
storage limitation, not a false-positive finding for request keys and tokens.

Encrypting these records with a key stored alongside them would not address that
threat. Stronger protection needs a separate unlock secret or a different key
storage/lifecycle design, including migration and recovery behavior. Do not
suppress the storage finding solely because the values stay in the browser.

Signing in from a page keeps that page's route, including a secret link's
decryption key, in the tab's `sessionStorage` until the login round trip
returns (`website/src/shared/lib/loginReturn.ts`). It is removed on the next
app load in that tab or the next login click; an abandoned login leaves it
there until then.

### Backend Architecture

- `cli/`: the Rust CLI released as `yopass`; `cli/tests/compat.rs` checks it against the server, the website's OpenPGP.js, and messages from GnuPG and the removed Go CLI.
- `server/`: the Rust server published as `jhaals/yopass:latest`. Its design, the database contract and the test suites are described in [server/README.md](server/README.md).

### Adding New Features

1. **Security First**: Consider security implications of all changes
2. **Test-Driven Development**: Write tests before implementation
3. **Documentation**: Update relevant documentation
4. **Configuration**: Make features configurable when appropriate
5. **Backward Compatibility**: Maintain API compatibility unless it's a breaking change

### Performance Considerations

- **Frontend**: Use React best practices, avoid unnecessary re-renders
- **Backend**: Consider memory usage and CPU efficiency
- **Crypto**: Ensure cryptographic operations are performed client-side
- **Streaming**: Use streaming for large file uploads/downloads

## I want to help out

Fantastic! Here are ways to contribute:

### Good First Issues
Look for issues tagged with:
- `good first issue` - Perfect for newcomers
- `help wanted` - Ready to be picked up
- `documentation` - Improve docs and guides

### Areas That Need Help
- **Documentation improvements** - Always welcome
- **Test coverage** - Expand test suites
- **Accessibility** - Improve a11y compliance
- **Internationalization** - Add new language translations
- **Performance** - Optimize critical paths
- **Security** - Security audits and improvements

## I need installation help

Yopass is designed to be easy to deploy:

### Docker Deployment (Recommended)
```bash
# Basic setup with docker-compose
cd deploy/
docker-compose up -d
```

### Manual Installation
For custom setups, refer to:
- [README.md](README.md) - Complete installation guide
- [deploy/](deploy/) - Example configurations
- [Documentation](https://yopass.se) - Detailed deployment guides

### Getting Help
- Check existing [GitHub issues](https://github.com/jhaals/yopass/issues)
- Read the [documentation](https://yopass.se)
- Ask questions in GitHub discussions

## Code of Conduct

- Be respectful and inclusive
- Focus on constructive feedback
- Help create a welcoming environment for all contributors
- Follow the [GitHub Community Guidelines](https://docs.github.com/en/site-policy/github-terms/github-community-guidelines)

## Resources

- **Project Documentation**: [README.md](README.md)
- **API Documentation**: Available in the codebase
- **Issue Tracker**: [GitHub Issues](https://github.com/jhaals/yopass/issues)

---

Thank you for contributing to Yopass! Your efforts help make secure secret sharing accessible to everyone. 🔐
