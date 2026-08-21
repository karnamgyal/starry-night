"use client";

// Before/after night-render slider (SPEC §8, §10.1).
import ReactCompareImage from "react-compare-image";
import { COLORS } from "@/lib/constants";

interface BeforeAfterProps {
  beforeUrl: string;
  afterUrl: string;
}

export default function BeforeAfter({ beforeUrl, afterUrl }: BeforeAfterProps) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">Tonight vs. fixed</h3>
      <div className="overflow-hidden rounded-lg">
        <ReactCompareImage
          leftImage={beforeUrl}
          rightImage={afterUrl}
          sliderLineColor={COLORS.accent}
        />
      </div>
      <div className="num flex justify-between text-[10px] uppercase tracking-wide text-muted-foreground">
        <span>Before · unshielded</span>
        <span>After · shielded</span>
      </div>
    </div>
  );
}
