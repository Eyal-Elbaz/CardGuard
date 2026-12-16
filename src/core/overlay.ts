/**
 * Pure overlay-coverage decision shared by tests and the content script.
 *
 * A card field counts as overlaid only when a substantial portion of it is
 * covered by elements that either paint over it or visibly intercept clicks.
 * Single-point and decorative coverage (labels, tooltips, CardGuard's own
 * badge) never triggers the signal.
 */
export interface OverlaySample {
  /** An element other than the field (and unrelated to it) occupies the point. */
  covered: boolean;
  /** The covering element paints pixels (background, image, or media). */
  painted: boolean;
  /** True for CardGuard's own badge, associated labels, and ancestors/descendants of the field. */
  associated: boolean;
}

export interface OverlayAssessment {
  overlaid: boolean;
  coveredPoints: number;
  sampledPoints: number;
}

/** Minimum fraction of sample points that must be painted-over coverage. */
const UNTRUSTED_PAINTED_FRACTION = 0.6;
const UNTRUSTED_ANY_FRACTION = 0.8;

export function assessOverlay(
  samples: readonly OverlaySample[],
  trustedDomain: boolean,
): OverlayAssessment {
  if (samples.length === 0) {
    return { overlaid: false, coveredPoints: 0, sampledPoints: 0 };
  }
  const relevant = samples.filter((sample) => sample.covered && !sample.associated);
  const painted = relevant.filter((sample) => sample.painted).length;
  const any = relevant.length;

  if (trustedDomain) {
    const overlaid = painted === samples.length || any === samples.length;
    return {
      overlaid,
      coveredPoints: painted,
      sampledPoints: samples.length,
    };
  }

  return {
    overlaid:
      painted >= Math.ceil(samples.length * UNTRUSTED_PAINTED_FRACTION) ||
      any >= Math.ceil(samples.length * UNTRUSTED_ANY_FRACTION),
    coveredPoints: painted,
    sampledPoints: samples.length,
  };
}
