import { lazy } from 'react'
import { Route, Routes } from 'react-router-dom'
import { useApi, type Meta } from './api'
import Shell from './components/Shell'
import ExplorePage from './pages/ExplorePage'

const HomePage = lazy(() => import('./pages/HomePage'))
const GlossaryPage = lazy(() => import('./pages/GlossaryPage'))
const InvestigatePage = lazy(() => import('./pages/InvestigatePage'))
const AnalysisPage = lazy(() => import('./pages/AnalysisPage'))
const WorkspacePage = lazy(() => import('./pages/WorkspacePage'))
const ComparePage = lazy(() => import('./pages/ComparePage'))
const TimelinePage = lazy(() => import('./pages/TimelinePage'))
const DashboardPage = lazy(() => import('./pages/DashboardPage'))
const InvestigationDetailPage = lazy(() => import('./pages/InvestigationDetailPage'))
const ReportsPage = lazy(() => import('./pages/ReportsPage'))
const SourcesPage = lazy(() => import('./pages/SourcesPage'))
const OverviewPage = lazy(() => import('./pages/OverviewPage'))
const GisExplorerPage = lazy(() => import('./pages/GisExplorerPage'))
const NgplPage = lazy(() => import('./pages/NgplPage'))
const CgdPage = lazy(() => import('./pages/CgdPage'))
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'))
const ObservatoryPage = lazy(() => import('./pages/ObservatoryPage'))
const MlLabPage = lazy(() => import('./pages/MlLabPage'))
const LivePage = lazy(() => import('./pages/LivePage'))
const PollutantsPage = lazy(() => import('./pages/PollutantsPage'))
const MlOpsPage = lazy(() => import('./pages/MlOpsPage'))
const EventsPage = lazy(() => import('./pages/EventsPage'))
const AboutPage = lazy(() => import('./pages/AboutPage'))
const AboutTechnicalPage = lazy(() => import('./pages/AboutTechnicalPage'))

export default function App() {
  const { data: meta, loading, error, reload } = useApi<Meta>('/meta')

  if (loading || (!meta && !error)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <div className="text-center">
          <div className="mx-auto mb-4 flex h-10 w-10 items-center justify-center rounded-lg bg-gradient-to-br from-forest-500 to-teal-500 text-white">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden>
              <path d="M4 7h16M4 12h10M4 17h13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              <circle cx="18" cy="12" r="1.6" fill="#a5f3fc" />
              <circle cx="19" cy="17" r="1.6" fill="#a5f3fc" />
            </svg>
          </div>
          <div className="text-[15px] font-semibold text-ink">GasGuard AI</div>
          <div className="text-[11px] text-muted">Loading the evidence base…</div>
        </div>
      </div>
    )
  }

  if (error || !meta) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper p-6">
        <div className="card max-w-xl p-8">
          <div className="eyebrow mb-2 text-critical">API unavailable</div>
          <h1 className="text-xl font-semibold text-ink">The evidence base did not load</h1>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">
            {error ?? 'Unknown error'}. Start the FastAPI service on port 8001 and ensure the SQLite database has been
            built. No placeholder figures will be shown.
          </p>
          <button className="btn btn-primary mt-5" onClick={reload}>
            Retry connection
          </button>
        </div>
      </div>
    )
  }

  return (
    <Routes>
      <Route element={<Shell meta={meta} />}>
        <Route index element={<ExplorePage />} />
        <Route path="overview" element={<HomePage />} />
        <Route path="explore" element={<ExplorePage />} />
        <Route path="live" element={<LivePage />} />
        <Route path="investigations" element={<LivePage />} />
        <Route path="investigations/history" element={<WorkspacePage />} />
        <Route path="pollutants" element={<PollutantsPage />} />
        <Route path="mlops" element={<MlOpsPage />} />
        <Route path="pollutants/:view" element={<PollutantsPage />} />
        <Route path="investigate" element={<InvestigatePage />} />
        <Route path="analysis" element={<AnalysisPage />} />
        <Route path="analysis/:id" element={<InvestigationDetailPage />} />
        <Route path="workspace" element={<WorkspacePage />} />
        <Route path="compare" element={<ComparePage />} />
        <Route path="timeline" element={<TimelinePage />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route path="events" element={<EventsPage />} />
        <Route path="about" element={<AboutPage />} />
        <Route path="glossary" element={<GlossaryPage />} />
        <Route path="about/technical" element={<AboutTechnicalPage />} />
        <Route path="reports" element={<ReportsPage />} />
        <Route path="sources" element={<SourcesPage />} />
        <Route path="national" element={<OverviewPage />} />
        <Route path="gis" element={<GisExplorerPage />} />
        <Route path="ngpl" element={<NgplPage />} />
        <Route path="cgd" element={<CgdPage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route path="data" element={<ObservatoryPage />} />
        <Route path="ml" element={<MlLabPage />} />
        <Route
          path="*"
          element={
            <div className="py-20 text-center">
              <div className="eyebrow mb-2">404</div>
              <h1 className="text-2xl font-semibold">This page is not part of the investigation workspace</h1>
              <p className="mt-2 text-[13px] text-muted">
                Use the navigation to return to the Overview or the Investigate workspace.
              </p>
            </div>
          }
        />
      </Route>
    </Routes>
  )
}
