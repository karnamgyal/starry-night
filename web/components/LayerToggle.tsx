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
      <Tabs value={layer} onValueChange={(v) => onLayerChange(v as MapLayer)}>
        <TabsList className="w-full">
          <TabsTrigger value="vnl" className="flex-1" disabled={!showCells}>
            VNL
          </TabsTrigger>
          <TabsTrigger value="growth" className="flex-1" disabled={!showCells}>
            Growth
          </TabsTrigger>
        </TabsList>
      </Tabs>

      <button
        type="button"
        onClick={() => onShowCellsChange(!showCells)}
        aria-pressed={showCells}
        aria-label={showCells ? "Hide colored grid" : "Show colored grid"}
        className="flex w-full items-center justify-between rounded-lg border-2 px-3 py-2.5 text-sm font-medium transition-colors"
        style={{
          borderColor: showCells ? COLORS.accent : "var(--border)",
          color: showCells ? COLORS.accent : "var(--muted-foreground)",
        }}
      >
        <span>Colored grid</span>
        <span
          className="num rounded px-2 py-0.5 text-xs"
          style={{
            background: showCells ? COLORS.accent : "transparent",
            color: showCells ? "#fff" : "inherit",
            border: showCells ? "none" : "1px solid var(--border)",
          }}
        >
          {showCells ? "On" : "Off"}
        </span>
      </button>
    </div>
  );
}
