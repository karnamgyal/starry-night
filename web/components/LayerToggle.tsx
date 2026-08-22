"use client";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { MapLayer } from "@/components/WorldMap";

interface LayerToggleProps {
  layer: MapLayer;
  onLayerChange: (layer: MapLayer) => void;
}

export default function LayerToggle({ layer, onLayerChange }: LayerToggleProps) {
  return (
    <Tabs value={layer} onValueChange={(v) => onLayerChange(v as MapLayer)}>
      <TabsList className="w-full">
        <TabsTrigger value="severity" className="flex-1">
          Severity
        </TabsTrigger>
        <TabsTrigger value="growth" className="flex-1">
          Growth
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
