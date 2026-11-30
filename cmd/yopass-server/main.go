package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/jhaals/yopass/pkg/server"
	"github.com/jhaals/yopass/pkg/yopass"
	"github.com/spf13/viper"
	"go.uber.org/zap"
)

func main() {
	logger := configureZapLogger()

	// Handle health check mode
	if viper.GetBool("health-check") {
		db, err := setupDatabase(logger)
		if err != nil {
			logger.Error("Failed to setup database", zap.Error(err))
			os.Exit(1)
		}
		if err := performHealthCheck(logger, db); err != nil {
			logger.Error("Health check failed", zap.Error(err))
			os.Exit(1)
		}
		logger.Info("Health check passed")
		os.Exit(0)
	}

	logger.Warn("The Go server is deprecated and will be removed in a future major release; switch to the Rust server, the jhaals/yopass image")

	registry := setupRegistry()
	licenseStatus := setupLicense(logger, registry)

	if err := validateFlags(licenseStatus, logger); err != nil {
		logger.Fatal(err.Error(), zap.Error(err))
	}

	oidcProvider, cookieCodec, err := setupOIDC(logger, licenseStatus)
	if err != nil {
		logger.Fatal("failed to initialize OIDC provider", zap.Error(err))
	}

	apiTokens, err := resolveAPITokens()
	if err != nil {
		logger.Fatal(err.Error(), zap.Error(err))
	}
	if len(apiTokens) > 0 {
		names := make([]string, len(apiTokens))
		for i, t := range apiTokens {
			names[i] = t.Name
		}
		logger.Info("API token authentication enabled", zap.Strings("tokens", names))
	}

	auditLogger, err := setupAuditLogger(logger)
	if err != nil {
		logger.Fatal("failed to initialize audit logger", zap.Error(err))
	}

	webhooks, err := setupWebhooks(logger, registry)
	if err != nil {
		logger.Fatal("failed to initialize webhook notifier", zap.Error(err))
	}

	maxFileSize, err := resolveMaxFileSize(logger, licenseStatus.CurrentlyValid())
	if err != nil {
		logger.Fatal(err.Error(), zap.Error(err))
	}

	db, err := setupDatabase(logger)
	if err != nil {
		logger.Fatal("failed to setup database", zap.Error(err))
	}
	// Expired files still need cleanup when uploads are disabled.
	fileStore, err := setupFileStore(logger, db)
	if err != nil {
		logger.Fatal("failed to setup file store", zap.Error(err))
	}
	var uploadStore server.FileStore
	if !viper.GetBool("disable-upload") {
		uploadStore = fileStore

		// Warn if max-length exceeds DB backend limits without a dedicated file store
		if _, isDBStore := fileStore.(*server.DatabaseFileStore); isDBStore {
			const memcachedLimit int64 = 1 * 1024 * 1024 // 1MB default memcached item limit
			if maxFileSize > memcachedLimit {
				logger.Warn("max-file-size exceeds typical database backend limits without a file store configured",
					zap.String("max-file-size", server.FormatSize(maxFileSize)),
					zap.String("db-limit", server.FormatSize(memcachedLimit)),
					zap.String("hint", "consider using --file-store disk or --file-store s3 for large file support"),
				)
			}
		}
	}

	cert := viper.GetString("tls-cert")
	key := viper.GetString("tls-key")
	quit := make(chan os.Signal, 1)

	// Atoi, not viper.GetInt: GetInt turns a typo into 0, which silently disables notes.
	maxNoteLength, err := strconv.Atoi(strings.TrimSpace(viper.GetString("max-request-note-length")))
	if err != nil || maxNoteLength < 0 || maxNoteLength > server.MaxRequestNoteLengthCap {
		logger.Fatal(fmt.Sprintf("--max-request-note-length must be an integer between 0 and %d", server.MaxRequestNoteLengthCap),
			zap.String("max-request-note-length", viper.GetString("max-request-note-length")))
	}

	defaultOneTimeSecrets := viper.GetBool("default-onetime-secrets")
	y := server.Server{
		DB:                    db,
		FileStore:             uploadStore,
		MaxLength:             viper.GetInt("max-length"),
		MaxFileSize:           maxFileSize,
		MaxRequestNoteLength:  maxNoteLength,
		Registry:              registry,
		ForceOneTimeSecrets:   viper.GetBool("force-onetime-secrets"),
		DefaultOneTimeSecrets: &defaultOneTimeSecrets,
		DefaultReadReceipt:    viper.GetBool("default-read-receipt"),
		AssetPath:             viper.GetString("asset-path"),
		Logger:                logger,
		TrustedProxies:        getStringSliceCSV("trusted-proxies"),
		Version:               version,
		License:               licenseStatus,
		OIDCProvider:          oidcProvider,
		CookieCodec:           cookieCodec,
		Audit:                 auditLogger,
		Webhooks:              webhooks,
		FileTransferTimeout:   effectiveFileTransferTimeout(),

		Argon2:                viper.GetBool("argon2"),
		ReadOnly:              viper.GetBool("read-only"),
		DisableUpload:         viper.GetBool("disable-upload"),
		PrefetchSecret:        viper.GetBool("prefetch-secret"),
		DisableFeatures:       viper.GetBool("disable-features"),
		DisableOneClickLink:   viper.GetBool("disable-one-click-link"),
		NoLanguageSwitcher:    viper.GetBool("no-language-switcher"),
		NoThemeSwitcher:       viper.GetBool("no-theme-switcher"),
		DisableSecretRequests: viper.GetBool("disable-secret-requests"),
		DisableReadReceipts:   viper.GetBool("disable-read-receipts"),

		RequireAuth:          creationRequiresAuth(),
		RequireAuthAll:       viper.GetBool("require-auth-all"),
		AllowUnverifiedEmail: !viper.GetBool("oidc-require-verified-email"),
		AllowedEmailDomains:  getStringSliceCSV("oidc-allowed-domains"),
		APITokens:            apiTokens,

		CORSAllowOrigin:  viper.GetString("cors-allow-origin"),
		FrontendURL:      viper.GetString("frontend-url"),
		PrivacyNoticeURL: viper.GetString("privacy-notice-url"),
		ImprintURL:       viper.GetString("imprint-url"),
		PublicURL:        viper.GetString("public-url"),
		LogoURL:          viper.GetString("logo-url"),

		AppName:          viper.GetString("app-name"),
		HideAppName:      viper.GetBool("hide-app-name"),
		ThemeLight:       viper.GetString("theme-light"),
		ThemeDark:        viper.GetString("theme-dark"),
		ThemeCustomLight: viper.GetString("theme-custom-light"),
		ThemeCustomDark:  viper.GetString("theme-custom-dark"),

		AllowCustomExpiration: viper.GetBool("allow-custom-expiration"),
		MinExpiration:         expirationSeconds(viper.GetString("min-expiration")),
		MaxExpiration:         expirationSeconds(viper.GetString("max-expiration")),
		DefaultExpiry:         viper.GetString("default-expiry"),
		ForceExpiration:       viper.GetString("force-expiration"),
	}
	// Start cleanup goroutine for file store (disk or S3)
	cleanupCtx, cleanupCancel := context.WithCancel(context.Background())
	defer cleanupCancel()
	// Business feature gates re-check the expiry timestamp on every request,
	// so an expired license degrades the server without a restart; this
	// monitor only makes that visible in the logs.
	if licenseStatus.Valid {
		go server.StartLicenseExpiryMonitor(cleanupCtx, licenseStatus, time.Hour, logger)
	}
	startFileCleanup(cleanupCtx, fileStore, logger)

	yopassSrv := newApplicationServer(
		fmt.Sprintf("%s:%d", viper.GetString("address"), viper.GetInt("port")),
		y.HTTPHandler(),
	)
	go func() {
		logger.Info("Starting yopass server", zap.String("address", yopassSrv.Addr))
		logger.Info("Loading assets from: ", zap.String("asset-path", y.AssetPath))
		err := listenAndServe(yopassSrv, cert, key)
		if !errors.Is(err, http.ErrServerClosed) {
			logger.Fatal("yopass stopped unexpectedly", zap.Error(err))
		}
	}()

	metricsServer := newMetricsServer(
		fmt.Sprintf("%s:%d", viper.GetString("address"), viper.GetInt("metrics-port")),
		metricsHandler(registry),
	)
	if port := viper.GetInt("metrics-port"); port > 0 {
		go func() {
			logger.Info("Starting yopass metrics server", zap.String("address", metricsServer.Addr))
			err := listenAndServe(metricsServer, cert, key)
			if !errors.Is(err, http.ErrServerClosed) {
				logger.Fatal("metrics server stopped unexpectedly", zap.Error(err))
			}
		}()
	}

	signal.Notify(quit, os.Interrupt, syscall.SIGINT, syscall.SIGTERM)
	sig := <-quit
	logger.Info("Shutting down HTTP server", zap.String("signal", sig.String()))
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := yopassSrv.Shutdown(ctx); err != nil {
		logger.Fatal("shutdown error: %s", zap.Error(err))
	}
	if port := viper.GetInt("metrics-port"); port > 0 {
		if err := metricsServer.Shutdown(ctx); err != nil {
			logger.Fatal("shutdown error: %s", zap.Error(err))
		}
	}
	if webhooks != nil {
		webhooks.Stop()
	}
	if err := auditLogger.Sync(); err != nil {
		logger.Error("failed to flush audit log on shutdown", zap.Error(err))
	}
	logger.Info("Server shut down")
}

func effectiveFileTransferTimeout() time.Duration {
	if timeout := viper.GetDuration("file-transfer-timeout"); timeout != 0 {
		return timeout
	}
	return viper.GetDuration("request-timeout")
}

// Bound decoded headers per HTTP/2 stream to limit compression amplification.
const maxHeaderBytes = 16 << 10

// Stream deadlines cannot unblock HTTP/2's connection writer if the peer
// stops reading. Keep this progress limit even when request timeouts are off.
const http2WriteByteTimeout = 30 * time.Second

// net/http allocates a frame's read buffer from the length in its header,
// before the payload arrives, and keeps it for the connection's lifetime.
// Accept the protocol's 16 KiB default rather than net/http's 1 MiB.
const http2MaxReadFrameSize = 16 << 10

func newMetricsServer(addr string, handler http.Handler) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		MaxHeaderBytes:    maxHeaderBytes,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       120 * time.Second,
		HTTP2:             &http.HTTP2Config{MaxReadFrameSize: http2MaxReadFrameSize, WriteByteTimeout: http2WriteByteTimeout},
	}
}

// http2ProgressLimit extends the HTTP/2 progress limit to flow control when
// request timeouts are off. A peer that grants no flow-control window blocks
// the handler while the socket stays writable, so WriteByteTimeout never runs,
// and only the stream's write deadline, unset without WriteTimeout, ends it.
func http2ProgressLimit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ProtoMajor != 2 {
			next.ServeHTTP(w, r)
			return
		}
		p := &progressWriter{ResponseWriter: w}
		next.ServeHTTP(p, r)
		if p.wrote {
			p.arm(time.Now().Add(http2WriteByteTimeout)) // the final flush waits on the window too
		}
	})
}

// outOfReach is a stream deadline that never fires; see progressWriter.arm.
const outOfReach = 100 * 365 * 24 * time.Hour

// progressWriter arms the stream's write deadline only while a write is in
// progress, so a handler pausing between writes (slow storage) is not reset.
type progressWriter struct {
	http.ResponseWriter
	handlerDeadline time.Time // zero if the handler set none
	wrote           bool
}

func (p *progressWriter) Unwrap() http.ResponseWriter { return p.ResponseWriter }

func (p *progressWriter) SetWriteDeadline(deadline time.Time) error {
	p.handlerDeadline = deadline
	return http.NewResponseController(p.ResponseWriter).SetWriteDeadline(deadline)
}

// arm sets the stream deadline, never past the handler's own. A zero deadline
// is pushed out of reach instead of cleared: net/http starts a new timer for
// a cleared deadline even after the stream has ended.
func (p *progressWriter) arm(deadline time.Time) {
	if !p.handlerDeadline.IsZero() && p.handlerDeadline.Before(deadline) {
		deadline = p.handlerDeadline
	}
	// HTTP/2 streams always support deadlines.
	_ = http.NewResponseController(p.ResponseWriter).SetWriteDeadline(deadline)
}

// FlushError waits on the flow-control window like Write does.
func (p *progressWriter) FlushError() error {
	p.arm(time.Now().Add(http2WriteByteTimeout))
	err := http.NewResponseController(p.ResponseWriter).Flush()
	p.arm(time.Now().Add(outOfReach))
	return err
}

func (p *progressWriter) Write(b []byte) (int, error) {
	const chunk = 32 << 10 // progress is measured per write of this size
	if len(b) == 0 {
		return 0, nil
	}
	p.wrote = true
	written := 0
	for {
		p.arm(time.Now().Add(http2WriteByteTimeout))
		n, err := p.ResponseWriter.Write(b[written:min(len(b), written+chunk)])
		written += n
		if err == nil && n == 0 {
			err = io.ErrShortWrite
		}
		if err != nil || written == len(b) {
			p.arm(time.Now().Add(outOfReach))
			return written, err
		}
	}
}

func newApplicationServer(addr string, handler http.Handler) *http.Server {
	requestTimeout := viper.GetDuration("request-timeout")
	if requestTimeout == 0 {
		handler = http2ProgressLimit(handler)
	}
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		TLSConfig:         &tls.Config{MinVersion: tls.VersionTLS12},
		MaxHeaderBytes:    maxHeaderBytes,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       requestTimeout,
		WriteTimeout:      requestTimeout,
		IdleTimeout:       120 * time.Second,
		HTTP2:             &http.HTTP2Config{MaxReadFrameSize: http2MaxReadFrameSize, WriteByteTimeout: http2WriteByteTimeout},
	}
}

// Flags have already been validated before constructing the server.
func expirationSeconds(value string) int32 {
	seconds, _ := yopass.ParseExpirationDuration(value)
	return seconds
}

func startFileCleanup(ctx context.Context, fileStore server.FileStore, logger *zap.Logger) {
	if !viper.GetBool("disable-file-cleanup") {
		if ds, ok := fileStore.(*server.DiskFileStore); ok {
			interval := time.Duration(viper.GetInt("cleanup-interval")) * time.Second
			logger.Info("Starting disk file store cleanup", zap.Duration("interval", interval))
			go server.StartDiskCleanup(ctx, ds, interval, logger)
		} else if s3s, ok := fileStore.(*server.S3FileStore); ok {
			interval := time.Duration(viper.GetInt("cleanup-interval")) * time.Second
			logger.Info("Starting S3 file store cleanup", zap.Duration("interval", interval))
			go server.StartS3Cleanup(ctx, s3s, interval, logger)
		}
	}
}
