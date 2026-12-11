import { SidePanel, Toasts } from "./Alerts.tsx";
import { DetailPanel } from "./DetailPanel.tsx";
import { FleetList } from "./FleetList.tsx";
import { MapView } from "./MapView.tsx";
import { TopBar } from "./TopBar.tsx";

// Layout only. App reads no state, so a new snapshot never re-renders the whole page.
export function App() {
  return (
    <div className="layout">
      <TopBar />
      <FleetList />
      <MapView />
      <DetailPanel />
      <SidePanel />
      <Toasts />
    </div>
  );
}
