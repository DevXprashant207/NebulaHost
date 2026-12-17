import { Suspense, lazy, useEffect, useState } from "react"
import axios from "axios"
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  GitBranch,
  Github,
  Globe,
  Hammer,
  Link2,
  Loader2,
  Rocket,
  RotateCcw,
  ShieldCheck,
  Trash2,
  UploadCloud,
  Zap,
} from "lucide-react"

const NebulaBackground = lazy(() => import("./NebulaBackground"))

const BACKEND_UPLOAD_URL = import.meta.env.VITE_UPLOAD_URL || "/api"
const HOST_DOMAIN =
  import.meta.env.VITE_HOST_DOMAIN ||
  (typeof window !== "undefined" && window.location.hostname.endsWith("nebula.prashantdev.site")
    ? "nebula.prashantdev.site"
    : "localhost:3001")
const HOST_PROTOCOL =
  import.meta.env.VITE_HOST_PROTOCOL || (HOST_DOMAIN.includes("localhost") ? "http" : "https")
const GITHUB_URL_REGEX = /^https?:\/\/(www\.)?github\.com\/[\w.-]+\/[\w.-]+(\.git)?\/?$/i
const HISTORY_STORAGE_KEY = "nebulahost_recent_deployments_"

interface AuthUser { id: string; login: string; isAdmin: boolean }

type DeployPhase = "idle" | "uploading" | "uploaded" | "building" | "deployed" | "failed"

interface DeploymentRecord {
  id: string
  repoUrl: string
  url: string
  createdAt: string
}

const STEPPER_STAGES = [
  { key: "clone", label: "Clone", icon: GitBranch },
  { key: "build", label: "Build", icon: Hammer },
  { key: "upload", label: "Upload", icon: UploadCloud },
  { key: "live", label: "Live", icon: Globe },
] as const

const FEATURE_TILES = [
  {
    icon: Zap,
    title: "Instant builds",
    description: "Automatic Vite and Create React App detection with zero configuration.",
  },
  {
    icon: Globe,
    title: "Isolated subdomains",
    description: "Each deployment is routed to its own isolated subdomain.",
  },
  {
    icon: ShieldCheck,
    title: "Static & secure",
    description: "Served directly from Cloudflare R2 object storage with MIME safety.",
  },
] as const

function getActiveStageIndex(phase: DeployPhase): number {
  switch (phase) {
    case "uploading":
      return 0
    case "uploaded":
      return 1
    case "building":
      return 2
    case "deployed":
      return 3
    default:
      return -1
  }
}

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${mins}:${secs.toString().padStart(2, "0")}`
}

function formatRepoName(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.pathname.replace(/^\/|\.git$/g, "") || url
  } catch {
    return url
  }
}

export function Landing() {
  const [repoUrl, setRepoUrl] = useState("")
  const [uploadId, setUploadId] = useState("")
  const [phase, setPhase] = useState<DeployPhase>("idle")
  const [error, setError] = useState("")
  const [copied, setCopied] = useState(false)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [authUser, setAuthUser] = useState<AuthUser | null>(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [recentDeployments, setRecentDeployments] = useState<DeploymentRecord[]>([])

  useEffect(() => {
    axios.get<AuthUser>(`${BACKEND_UPLOAD_URL}/auth/me`).then(({ data }) => {
      setAuthUser(data)
      try {
        const saved = localStorage.getItem(`${HISTORY_STORAGE_KEY}${data.id}`)
        setRecentDeployments(saved ? JSON.parse(saved) : [])
      } catch { setRecentDeployments([]) }
    }).catch(() => setAuthUser(null)).finally(() => setAuthLoading(false))
  }, [])

  const trimmedUrl = repoUrl.trim()
  const isUrlValid = GITHUB_URL_REGEX.test(trimmedUrl)
  const showInvalidHint = trimmedUrl.length > 0 && !isUrlValid
  const isBusy = phase === "uploading" || phase === "uploaded" || phase === "building"
  const deployedUrl = uploadId ? `${HOST_PROTOCOL}://${uploadId}.${HOST_DOMAIN}/` : ""
  const activeStageIndex = getActiveStageIndex(phase)

  useEffect(() => {
    if (!isBusy) return
    const timer = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1)
    }, 1000)
    return () => clearInterval(timer)
  }, [isBusy])

  useEffect(() => {
    if (!uploadId || phase === "deployed" || phase === "failed" || phase === "idle") {
      return
    }

    const interval = setInterval(async () => {
      try {
        const response = await axios.get(`${BACKEND_UPLOAD_URL}/status`, {
          params: { id: uploadId },
        })
        const status = response.data?.status as DeployPhase | null

        if (status === "uploaded" || status === "building" || status === "deployed" || status === "failed") {
          setPhase(status)
          if (status === "deployed") {
            const record: DeploymentRecord = {
              id: uploadId,
              repoUrl: repoUrl.trim(),
              url: `${HOST_PROTOCOL}://${uploadId}.${HOST_DOMAIN}/`,
              createdAt: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            }
            setRecentDeployments((prev) => {
              const updated = [record, ...prev.filter((item) => item.id !== uploadId)].slice(0, 5)
              if (authUser) localStorage.setItem(`${HISTORY_STORAGE_KEY}${authUser.id}`, JSON.stringify(updated))
              return updated
            })
          }
          if (status === "failed") {
            setError("Build or upload failed. Check your repository's build script and storage credentials.")
          }
        }
      } catch {
        setError("Lost connection to upload-service while polling deployment status.")
        setPhase("failed")
      }
    }, 2000)

    return () => clearInterval(interval)
  }, [uploadId, phase, repoUrl, authUser])

  async function handleDeploy(e: React.FormEvent) {
    e.preventDefault()
    if (!authUser) { setError("Sign in with GitHub to deploy."); return }
    const trimmed = repoUrl.trim()

    if (!GITHUB_URL_REGEX.test(trimmed)) {
      setError("Enter a valid public GitHub repository URL (e.g. https://github.com/username/react-app).")
      return
    }

    setError("")
    setElapsedSeconds(0)
    setPhase("uploading")
    setUploadId("")

    try {
      const res = await axios.post(`${BACKEND_UPLOAD_URL}/deploy`, { repoUrl: trimmed })
      setUploadId(res.data.id)
      setPhase("uploaded")
    } catch (err: unknown) {
      const failure = axios.isAxiosError(err) ? err : null
      const message =
        failure?.response?.data?.error ||
        (err instanceof Error ? err.message : null) ||
        "Failed to start deployment. Make sure upload-service is running."
      setError(message)
      setPhase("failed")
    }
  }

  function handleReset() {
    setRepoUrl("")
    setUploadId("")
    setPhase("idle")
    setError("")
    setCopied(false)
    setElapsedSeconds(0)
  }

  async function handleCopy(urlToCopy = deployedUrl) {
    if (!urlToCopy) return
    await navigator.clipboard.writeText(urlToCopy)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  function clearHistory() {
    setRecentDeployments([])
    if (authUser) localStorage.removeItem(`${HISTORY_STORAGE_KEY}${authUser.id}`)
  }

  async function handleLogout() {
    try {
      await axios.post(`${BACKEND_UPLOAD_URL}/auth/logout`)
      setAuthUser(null)
      setRecentDeployments([])
      setUploadId("")
      setPhase("idle")
    } catch {
      setError("Could not sign out. Please try again.")
    }
  }

  return (
    <div className="relative min-h-screen flex flex-col bg-transparent text-[var(--nh-text-primary)]">
      {/* Lazy-loaded Interactive 3D WebGL Background */}
      <Suspense fallback={null}>
        <NebulaBackground />
      </Suspense>

      {/* Top Navigation */}
      <header className="relative z-20 w-full border-b border-[var(--nh-border)]/80 bg-[#08090d]/70 backdrop-blur-md">
        <div className="max-w-[1100px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between">
          <div className="flex items-center">
            <img
              src="/nebulahost-logo.png"
              alt="NebulaHost"
              className="h-8 w-auto rounded-md object-contain"
            />
          </div>

          <div
            className="hidden sm:inline-flex items-center gap-2 px-2.5 py-1 rounded-md border border-[var(--nh-border)] bg-[var(--nh-surface)]/80 text-xs text-[var(--nh-text-secondary)]"
            aria-label="System status"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--nh-success)]" />
            All systems operational
          </div>
          <div className="ml-3 text-xs text-[var(--nh-text-secondary)]">
            {authUser ? (
              <button type="button" onClick={handleLogout} className="hover:text-[var(--nh-text-primary)]">
                @{authUser.login} · Sign out
              </button>
            ) : !authLoading ? (
              <a href={`${BACKEND_UPLOAD_URL}/auth/github`} className="hover:text-[var(--nh-text-primary)]">
                Sign in with GitHub
              </a>
            ) : null}
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="relative z-10 flex-1 w-full max-w-[1100px] mx-auto px-4 sm:px-6 pt-12 pb-16 sm:pt-16 sm:pb-20">
        <div className="max-w-[760px] mx-auto space-y-6">
          {/* Hero */}
          <section className="text-center space-y-4 pb-2">
            <div className="inline-flex items-center px-3 py-1 rounded-md border border-[var(--nh-border)] bg-[var(--nh-surface)]/80 backdrop-blur-sm text-xs font-medium text-[var(--nh-text-secondary)]">
              Static hosting · Vite &amp; CRA
            </div>
            <h1 className="text-3xl sm:text-5xl font-semibold tracking-tight leading-[1.12] text-[var(--nh-text-primary)]">
              Ship React apps in{" "}
              <span className="bg-gradient-to-r from-[var(--nh-accent-secondary)] via-[var(--nh-accent-primary)] to-[#38bdf8] bg-clip-text text-transparent">
                seconds
              </span>
            </h1>
            <p className="text-sm sm:text-base text-[var(--nh-text-secondary)] max-w-lg mx-auto leading-relaxed">
              Paste a public GitHub repository URL to clone, build, and host it on an isolated subdomain.
            </p>
          </section>

          {/* Deployment Workspace Card */}
          <section className="nh-surface p-6 space-y-6">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-md border border-[var(--nh-border)] bg-[var(--nh-surface-elevated)] flex items-center justify-center shrink-0">
                <Github className="w-4 h-4 text-[var(--nh-text-primary)]" />
              </div>
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[var(--nh-text-primary)]">
                  Deploy from GitHub
                </h2>
                <p className="text-xs text-[var(--nh-text-secondary)]">
                  Enter any public React repository URL. Press Enter or click Deploy.
                </p>
              </div>
            </div>

            <form onSubmit={handleDeploy} className="space-y-4">
              <div className="space-y-2">
                <label
                  htmlFor="github-url"
                  className="block text-xs font-medium text-[var(--nh-text-secondary)] uppercase tracking-wider"
                >
                  Public Repository URL
                </label>
                <div className="relative flex items-center">
                  <Link2 className="w-4 h-4 text-[var(--nh-text-secondary)] absolute left-3 pointer-events-none" />
                  <input
                    id="github-url"
                    type="url"
                    value={repoUrl}
                    onChange={(e) => {
                      setRepoUrl(e.target.value)
                      if (error) setError("")
                    }}
                    placeholder="https://github.com/username/react-app"
                    disabled={isBusy}
                    aria-invalid={showInvalidHint}
                    className={`font-mono-code w-full h-11 pl-9 pr-10 rounded-md border bg-[#08090d]/85 text-sm text-[var(--nh-text-primary)] placeholder:text-[#71717a] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nh-accent-primary)] focus-visible:border-[var(--nh-accent-primary)] disabled:opacity-50 disabled:cursor-not-allowed ${
                      showInvalidHint
                        ? "border-[var(--nh-error)]/70"
                        : isUrlValid
                        ? "border-[var(--nh-success)]/60"
                        : "border-[var(--nh-border)]"
                    }`}
                  />
                  {isUrlValid && (
                    <CheckCircle2
                      className="w-4 h-4 text-[var(--nh-success)] absolute right-3 pointer-events-none"
                      aria-label="Valid GitHub URL"
                    />
                  )}
                </div>
                {showInvalidHint && (
                  <p className="text-xs text-[var(--nh-error)] flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    Use a valid GitHub URL like https://github.com/username/repo
                  </p>
                )}
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-md border border-[var(--nh-error)]/40 bg-[var(--nh-error)]/10 p-3 text-xs sm:text-sm text-[var(--nh-error)]"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={isBusy || !isUrlValid || !authUser}
                  className="nh-btn-primary flex-1 h-10 px-4 rounded-md text-sm font-medium inline-flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nh-accent-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--nh-surface)]"
                >
                  {isBusy ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Deploying...
                    </>
                  ) : (
                    <>
                      <Rocket className="w-4 h-4" />
                      Deploy
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleReset}
                  disabled={isBusy}
                  aria-label="Reset deployment form"
                  title="Reset"
                  className="h-10 w-10 rounded-md border border-[var(--nh-border)] bg-[var(--nh-surface-elevated)] text-[var(--nh-text-secondary)] hover:text-[var(--nh-text-primary)] hover:border-[#343949] active:translate-y-px disabled:opacity-40 disabled:cursor-not-allowed transition-all duration-150 inline-flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nh-accent-primary)]"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
              </div>
            </form>
          </section>

          {/* Progress Stepper */}
          {phase !== "idle" && (
            <section className="nh-surface p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-[var(--nh-text-primary)]">
                    Deployment progress
                  </span>
                  {uploadId && (
                    <span className="font-mono-code text-xs px-2 py-0.5 rounded bg-[var(--nh-surface-elevated)] border border-[var(--nh-border)] text-[var(--nh-text-secondary)]">
                      {uploadId}
                    </span>
                  )}
                </div>
                <span className="font-mono-code text-xs text-[var(--nh-text-secondary)] inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5" />
                  {formatElapsed(elapsedSeconds)}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {STEPPER_STAGES.map((stage, index) => {
                  const Icon = stage.icon
                  const isDone = phase === "deployed" || activeStageIndex > index
                  const isActive = isBusy && activeStageIndex === index

                  return (
                    <div
                      key={stage.key}
                      className={`rounded-md border px-3 py-2.5 flex items-center gap-2.5 transition-all duration-200 ${
                        isDone
                          ? "border-[var(--nh-success)]/40 bg-[var(--nh-success)]/5 text-[var(--nh-text-primary)]"
                          : isActive
                          ? "border-[var(--nh-accent-primary)]/60 bg-[var(--nh-accent-primary)]/10 text-[var(--nh-text-primary)]"
                          : "border-[var(--nh-border)] bg-[#08090d]/50 text-[var(--nh-text-secondary)] opacity-65"
                      }`}
                    >
                      {isDone ? (
                        <CheckCircle2 className="w-4 h-4 text-[var(--nh-success)] shrink-0" />
                      ) : isActive ? (
                        <Loader2 className="w-4 h-4 text-[var(--nh-accent-primary)] animate-spin shrink-0" />
                      ) : (
                        <Icon className="w-4 h-4 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-medium truncate">{stage.label}</p>
                        <p className="text-[11px] text-[var(--nh-text-secondary)]">
                          {isDone ? "Done" : isActive ? "Running" : "Idle"}
                        </p>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          {/* Live Deployment Card */}
          {phase === "deployed" && deployedUrl && (
            <section className="nh-surface-elevated p-6 space-y-4 border-[var(--nh-success)]/35">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-[var(--nh-success)]/10 border border-[var(--nh-success)]/30 text-xs font-medium text-[var(--nh-success)]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--nh-success)]" />
                  Live
                </div>
                <span className="font-mono-code text-xs text-[var(--nh-text-secondary)]">
                  ID: {uploadId}
                </span>
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="deployed-url"
                  className="block text-xs font-medium text-[var(--nh-text-secondary)] uppercase tracking-wider"
                >
                  Deployed URL
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="deployed-url"
                    readOnly
                    value={deployedUrl}
                    className="font-mono-code flex-1 h-10 px-3 rounded-md border border-[var(--nh-border)] bg-[#08090d]/85 text-xs sm:text-sm text-[var(--nh-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nh-accent-primary)]"
                  />
                  <button
                    type="button"
                    onClick={() => handleCopy(deployedUrl)}
                    aria-label="Copy deployed URL"
                    className="h-10 px-3 rounded-md border border-[var(--nh-border)] bg-[var(--nh-surface)] text-xs font-medium text-[var(--nh-text-primary)] hover:border-[#343949] active:translate-y-px transition-all duration-150 inline-flex items-center gap-1.5 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nh-accent-primary)]"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[var(--nh-success)]" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-[var(--nh-text-secondary)]" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <a
                href={deployedUrl}
                target="_blank"
                rel="noreferrer"
                className="w-full h-10 rounded-md bg-[var(--nh-success)] hover:brightness-110 active:translate-y-px text-[#08090d] font-semibold text-sm inline-flex items-center justify-center gap-2 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nh-success)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--nh-surface)]"
              >
                Visit website
                <ExternalLink className="w-4 h-4" />
              </a>
            </section>
          )}

          {/* Compact Recent Deployments */}
          {recentDeployments.length > 0 && (
            <section className="nh-surface p-5 space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--nh-text-secondary)]">
                  Recent deployments
                </h2>
                <button
                  type="button"
                  onClick={clearHistory}
                  aria-label="Clear recent deployments"
                  title="Clear history"
                  className="p-1 rounded-md text-[var(--nh-text-secondary)] hover:text-[var(--nh-text-primary)] hover:bg-[var(--nh-surface-elevated)] active:translate-y-px transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nh-accent-primary)]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="divide-y divide-[var(--nh-border)]">
                {recentDeployments.map((item) => (
                  <div
                    key={item.id}
                    className="py-2 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex items-center gap-2.5">
                      <span className="font-mono-code text-xs px-1.5 py-0.5 rounded bg-[var(--nh-surface-elevated)] text-[#a78bfa] shrink-0">
                        {item.id}
                      </span>
                      <span className="text-xs font-medium text-[var(--nh-text-primary)] truncate">
                        {formatRepoName(item.repoUrl)}
                      </span>
                      <span className="text-[11px] text-[var(--nh-text-secondary)] shrink-0 hidden sm:inline">
                        {item.createdAt}
                      </span>
                    </div>
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open ${item.id} deployment`}
                      className="p-1.5 rounded-md border border-[var(--nh-border)] bg-[var(--nh-surface-elevated)] text-[var(--nh-text-secondary)] hover:text-[var(--nh-text-primary)] hover:border-[#343949] active:translate-y-px transition-all duration-150 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nh-accent-primary)]"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Feature Tiles */}
          <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {FEATURE_TILES.map((tile) => {
              const Icon = tile.icon
              return (
                <div key={tile.title} className="nh-surface p-4 space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--nh-text-primary)]">
                    <Icon className="w-3.5 h-3.5 text-[var(--nh-accent-primary)]" />
                    {tile.title}
                  </div>
                  <p className="text-xs text-[var(--nh-text-secondary)] leading-relaxed">
                    {tile.description}
                  </p>
                </div>
              )
            })}
          </section>
        </div>
      </main>

      {/* Minimal Footer */}
      <footer className="relative z-10 w-full border-t border-[var(--nh-border)]/80 bg-[#08090d]/60 backdrop-blur-sm py-5 text-center text-xs text-[var(--nh-text-secondary)]">
        NebulaHost · Static React Hosting
      </footer>
    </div>
  )
}
