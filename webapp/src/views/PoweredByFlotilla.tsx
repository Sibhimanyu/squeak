// "Powered by Flotilla": sharing runs on Flotilla (the owner's multiplayer layer); the feature itself is never called that.
// One mark, on shared-Pond surfaces only. The artwork is brand/logo/svg/flotilla-mark.svg, inlined with its own path data
// and drawn in one colour (currentColor: muted, the Pond accent on hover); see brand/logo/FLOTILLA-PROVENANCE.md.

export const FLOTILLA_SITE = "https://sibhimanyu.github.io/flotilla/";

export function PoweredByFlotilla() {
  return (
    <a class="powered-by" href={FLOTILLA_SITE} target="_blank" rel="noopener">
      <svg viewBox="0 0 520 420" width="17" height="14" aria-hidden="true" focusable="false">
        <g fill="currentColor" transform="rotate(-7 260 210)">
          <path
            transform="translate(0 -12)"
            d="M184 39C245 46 346 75 429 112C442 118 444 128 430 135C376 164 311 185 249 199C235 202 231 193 239 181C259 151 266 121 256 94C246 68 220 50 184 39Z"
          />
          <path
            transform="translate(-4 6)"
            d="M86 143C132 151 198 173 239 193C250 198 250 207 239 213C192 238 139 261 54 281C41 284 37 275 46 264C75 235 98 211 101 188C103 170 98 155 86 143Z"
          />
          <path
            transform="translate(0 12)"
            d="M190 245C233 253 290 274 326 293C337 299 337 307 326 313C287 336 243 353 176 369C163 372 159 363 168 352C192 326 210 304 212 284C213 268 207 254 190 245Z"
          />
        </g>
      </svg>
      <span>Powered by Flotilla</span>
    </a>
  );
}
