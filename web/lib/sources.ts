// Citations for numbers shown in the zone panel. Same sources as
// pipeline/constants.yaml and viirs_duriscoe/duriscoe.py — no invented papers.

export type SourceLink = { label: string; href: string };

export const DURISCOE_SOURCES: SourceLink[] = [
  {
    label: "Duriscoe et al. 2018 — ALR / all-sky glow (JQSRT 214)",
    href: "https://doi.org/10.1016/j.jqsrt.2018.04.028",
  },
  {
    label: "EOG annual VNL (Mines) — radiance input",
    href: "https://eogdata.mines.edu/nighttime_light/annual/",
  },
];

export const SAVINGS_SOURCES: SourceLink[] = [
  {
    label: "Toronto Hydro — ~$0.13/kWh business rates",
    href: "https://www.torontohydro.com/for-business/rates",
  },
  {
    label: "CER — Ontario grid ~30 g CO₂/kWh",
    href: "https://www.cer-rec.gc.ca/en/data-analysis/energy-markets/provincial-territorial-energy-profiles/",
  },
  {
    label: "DarkSky — upward waste from unshielded fixtures",
    href: "https://darksky.org/resources/what-is-light-pollution/",
  },
  {
    label: "City of Toronto — streetlight / LED conversion program",
    href: "https://www.toronto.ca/services-payments/streets-parking-transportation/",
  },
];

export const NELM_SOURCE: SourceLink = {
  label: "Crumey limiting magnitude (NELM from all-sky μ)",
  href: "https://doi.org/10.1093/mnras/stu1623",
};

/** Headline numbers for the landing page — global scale, not Toronto-specific. */
export const GLOBAL_LIGHT_STATS = [
  {
    value: "80%",
    label: "live under light-polluted skies",
  },
  {
    value: "+2.2%",
    label: "lit-area growth per year",
  },
  {
    value: "1 in 3",
    label: "cannot see the Milky Way",
  },
] as const;
