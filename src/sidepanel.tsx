import { useEffect, useState, type KeyboardEvent } from "react";
import { createRoot } from "react-dom/client";
import { openDatabase } from "./indexeddb";
import "./sidepanel.css";

const tabs = [
  { id: "captures", label: "Captures", empty: "No captures yet." },
  { id: "rules", label: "Rules", empty: "No rules yet." },
  { id: "settings", label: "Settings", empty: "No settings yet." },
] as const;

type TabId = (typeof tabs)[number]["id"];

function SidePanel() {
  const [activeTab, setActiveTab] = useState<TabId>("captures");

  useEffect(() => {
    openDatabase().catch((error: unknown) => {
      console.error("Failed to open Interceptor IndexedDB", error);
    });
  }, []);

  const active = tabs.find((tab) => tab.id === activeTab) ?? tabs[0];

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const currentIndex = tabs.findIndex((tab) => tab.id === activeTab);
    let nextIndex: number | undefined;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
    if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    }
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = tabs.length - 1;
    if (nextIndex === undefined) return;

    event.preventDefault();
    const nextTab = tabs[nextIndex];
    setActiveTab(nextTab.id);
    document.getElementById(`tab-${nextTab.id}`)?.focus();
  }

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900">
      <header className="border-b border-neutral-200 bg-white px-4 py-3">
        <h1 className="text-base font-semibold">Interceptor</h1>
      </header>
      <div
        className="flex border-b border-neutral-200 bg-white px-2"
        role="tablist"
        aria-label="Interceptor views"
        onKeyDown={handleKeyDown}
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            id={`tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            aria-controls={`panel-${tab.id}`}
            tabIndex={activeTab === tab.id ? 0 : -1}
            className={`border-b-2 px-3 py-2 text-sm font-medium outline-offset-2 transition-colors focus-visible:outline-2 focus-visible:outline-neutral-900 ${
              activeTab === tab.id
                ? "border-neutral-900 text-neutral-900"
                : "border-transparent text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900"
            }`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <main className="p-4">
        <section
          id={`panel-${active.id}`}
          role="tabpanel"
          aria-labelledby={`tab-${active.id}`}
          className="text-sm text-neutral-600"
        >
          {active.empty}
        </section>
      </main>
    </div>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Side panel root element is missing");
createRoot(root).render(<SidePanel />);
