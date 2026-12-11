# CardGuard threat model

## Purpose and scope

CardGuard provides a local warning layer for suspicious card-entry forms and
observable card-like data flows. It is designed to help a user notice
common skimming patterns. It does not prevent form submission, block network
requests, or certify a merchant as safe.

## Assets and trust boundaries

- Card digits and user-entered values are sensitive. CardGuard keeps typed
  digits only in an in-memory set in the page context and clears that set on
  `pagehide`.
- The website is untrusted. Page-context hooks can be modified or bypassed by
  the page, and events crossing into the isolated content script are treated as
  untrusted hints.
- The extension service worker and its local storage are trusted to aggregate
  signals without storing raw card data. Persistent reputation caches and
  user settings contain domains/settings, not form values.
- Optional reputation providers are external. Those checks are disabled by
  default and use registrable domains or hash prefixes, never full page URLs.

## What it detects

- Card-entry fields identified from autocomplete, field metadata, labels,
  input modes, and length patterns. A bare numeric `maxlength` (13-19 digits,
  or 3-4 with a numeric input mode) is weak evidence: it classifies as a card
  field only inside a form or root that also contains a field with strong card
  metadata, so OTP, PIN, phone, and postal-code inputs are not flagged.
- Hidden, zero-size, off-screen, or overlaid card fields.
- Top-level card fields whose own form does not embed a known processor frame,
  and fields in frames whose origin is not on the exact processor-origin
  allowlist. A processor frame elsewhere on the page does not vouch for
  unrelated forms.
- HTTP form actions and form actions whose registrable domain differs from the
  page's registrable domain.
- Card-like outbound request payloads observed by the main-world hooks or
  `webRequest`; a match to digits typed in a detected card field is stronger
  than a generic Luhn-valid value. Body inspection is bounded to a small
  prefix per payload and a cumulative budget per page; oversized or binary
  payloads are skipped.
- Optional domain-age, lookalike, bundled blocklist, and page-content
  heuristics.

## Scoring model

Signals are grouped into three confidence tiers. High-confidence evidence
(a typed-value match with an outbound payload, a malicious-domain match,
hidden or overlaid card collection) warns at every sensitivity level.
Medium-confidence evidence (untrusted payment frames, insecure or cross-origin
form destinations, generic card-like payloads) contributes strongly but a
single medium signal cannot produce a high-risk assessment at low sensitivity.
Low-confidence contextual evidence (missing support links, urgency wording,
young domains) is ignored entirely at or below 30% sensitivity and can warn
but never reach high risk by itself. Every assessment lists its reasons.

## What it cannot reliably detect

- **Cross-origin iframe internals:** browser same-origin restrictions prevent
  CardGuard from reading the fields inside unrelated cross-origin frames.
  Their origins can be assessed, but their contents cannot.
- **Some worker traffic:** extension APIs and browser limitations mean requests
  initiated by some dedicated/shared/service workers may not be observable or
  attributable to the originating tab.
- **Compromised first-party endpoints:** a malicious or compromised checkout
  endpoint on the merchant's own domain can look like an ordinary payment flow.
- Data sent through unsupported APIs, native applications, encrypted or
  transformed channels that the hooks cannot decode, or requests made before
  hooks execute. Payload inspection also skips bodies beyond a small size
  limit, so exfiltration hidden inside large uploads is not observed.
- **Path-scoped Web Risk entries:** the optional Google Web Risk lookup hashes
  only the domain-root canonical URL (over both schemes) so that no full page
  URL is ever sent externally. Threat entries registered only for deeper paths
  are therefore missed. The bundled blocklists and RDAP lookups have the same
  domain-only scope.
- A definitive judgment that a merchant or payment processor is trustworthy.

## Known evasions and false positives

An attacker may delay collection or transmission until after the page changes,
split digits across requests, encode data in unsupported formats, use an
unobserved worker or browser API, obscure field metadata, or use a compromised
first-party destination. Because the page hooks run in the MAIN world, the
website itself can detect, replace, or defeat them (for example by capturing
`fetch` and `XMLHttpRequest` first, deleting the hooks, or wrapping native
functions); hook reports are therefore treated as untrusted hints, and an
attacker who controls the page can bypass this detection layer entirely.
These behaviors can reduce signal quality; the extension does not treat an
absence of signals as proof of safety.

Legitimate merchants may use custom payment fields, third-party frames not yet
listed as processors, redirects to separate domains, or page text that matches
weak urgency heuristics. Such cases can produce warnings. The extension warns
but never blocks; users can review reasons, trust a site, or report a false
positive.

## Data handling and mitigations

- Raw card digits and user-typed values are not included in extension messages,
  UI, logs, persistent state, or external requests.
- Page hooks only emit boolean match hints, destination origin, channel, and
  relative timing. The isolated content script validates message shape and
  treats hints as untrusted.
- Request bodies are examined transiently, in memory, in two places: the
  page-context hooks read small text bodies through a size-bounded reader, and
  the background `webRequest` listener inspects the first bytes of request
  bodies during `onBeforeRequest`. Neither path stores, logs, or forwards body
  content; the original request is never consumed, modified, or blocked.
- Network observation is passive. CardGuard does not cancel or mutate requests.
- Reputation checks are optional and off by default. Local lists are matched
  locally; external lookups use only the minimum domain-derived information
  (the registrable domain, or hash prefixes of the domain-root URL).
- There is no analytics or telemetry.

## Reporting

Please report security concerns privately through GitHub's Security tab and
avoid publishing sensitive exploit details in public issues. False positives
can be reported through the issue form or the extension popup.
