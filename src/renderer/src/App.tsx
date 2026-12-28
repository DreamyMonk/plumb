import { Component, type ReactNode } from "react";
import { Redirect, Route, Switch, useLocation } from "wouter";
import { Shell } from "@/components/Shell";
import { Button } from "@/components/ui";
import { AlertsPage } from "@/pages/AlertsPage";
import { ChatPage } from "@/pages/ChatPage";
import { DashboardPage } from "@/pages/DashboardPage";
import { DashboardsPage } from "@/pages/DashboardsPage";
import { DatasetPage } from "@/pages/DatasetPage";
import { HomePage } from "@/pages/HomePage";
import { MetricsPage } from "@/pages/MetricsPage";
import { PredictPage } from "@/pages/PredictPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { StreamsPage } from "@/pages/StreamsPage";
import { TimelinePage } from "@/pages/TimelinePage";

/** Keeps the menu usable when one screen breaks. */
class ScreenBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="max-w-lg mx-auto px-6 py-16 text-center" role="alert">
        <h1 className="font-semibold text-lg">This screen ran into a problem</h1>
        <p className="text-ink-2 mt-1 mb-4">{this.state.error.message}</p>
        <Button onClick={() => this.setState({ error: null })}>Try again</Button>
      </div>
    );
  }
}

export function App() {
  const [location] = useLocation();
  return (
    <Shell>
      <ScreenBoundary key={location}>
        <Switch>
          <Route path="/" component={HomePage} />
          {/* The key gives each table and dashboard a fresh screen. */}
          <Route path="/data/:id">{({ id }) => <DatasetPage key={id} id={id} />}</Route>
          <Route path="/chat" component={ChatPage} />
          <Route path="/dashboards" component={DashboardsPage} />
          <Route path="/dashboards/:id">{({ id }) => <DashboardPage key={id} id={id} />}</Route>
          <Route path="/timeline" component={TimelinePage} />
          <Route path="/predict" component={PredictPage} />
          <Route path="/metrics" component={MetricsPage} />
          <Route path="/alerts" component={AlertsPage} />
          <Route path="/streams" component={StreamsPage} />
          <Route path="/settings" component={SettingsPage} />
          <Route>
            <Redirect to="/" replace />
          </Route>
        </Switch>
      </ScreenBoundary>
    </Shell>
  );
}
