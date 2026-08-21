"use client";

// Generated street time-lapse, muted loop (SPEC §10.2). Only rendered when
// the file exists — the panel hides missing media.
interface TimelapseProps {
  src: string;
}

export default function Timelapse({ src }: TimelapseProps) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">The same street, fixed</h3>
      <video
        src={src}
        muted
        loop
        playsInline
        autoPlay
        className="w-full rounded-lg"
      />
    </div>
  );
}
