"use client";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { COLORS } from "@/lib/constants";
import type { MapLayer } from "@/components/WorldMap";

interface LayerToggleProps {
  layer: MapLayer;
  onLayerChange: (layer: MapLayer) => void;
  showCells: boolean;
  onShowCellsChange: (show: boolean) => void;
}

export default function LayerToggle({
  layer,
  onLayerChange,
  showCells,
  onShowCellsChange,
}: LayerToggleProps) {
  return (
    <div className="space-y-2">
      <Tabs
        value={layer}
        onValueChange={(v) => onLayerChange(v as MapLayer)}
      >
        <TabsList className="w-full">
          <TabsTrigger value="severity" className="flex-1" disabled={!showCells}>
            Severity
          </TabsTrigger>
          <TabsTrigger value="growth" className="flex-1" disabled={!showCells}>
            Growth
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {/* The grid is measurement; the lit city underneath is the thing being
          measured. Being able to pull the grid off is what lets you see both. */}
      <button
        type="button"
        onClick={() => onShowCellsChange(!showCells)}
        aria-pressed={showCells}
        className="num flex w-full items-center justify-between rounded-lg border-2 px-3 py-2 text-xs font-medium tracking-wide transition-colors"
        style={{
          borderColor: showCells ? COLORS.accent : "var(--border)",
          color: showCells ? COLORS.accent : "var(--muted-foreground)",
        }}
      >
        <span>POLYGON OVERLAY</span>
        <span
          className="rounded px-2 py-0.5 text-[10px]"
          style={{
            background: showCells ? COLORS.accent : "transparent",
            color: showCells ? "#fff" : "inherit",
            border: showCells ? "none" : "1px solid var(--border)",
          }}
        >
          {showCells ? "ON" : "OFF"}
        </span>
      </button>
    </div>
  );
}
