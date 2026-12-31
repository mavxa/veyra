import version from "../../packages/VERSION?raw";
import { t } from "./lang";

export function Brand() {
  return <>
    <svg className="fox" width="40" height="40" viewBox="0 0 444 444" aria-hidden="true">
      <rect width="444" height="444" rx="90" fill="var(--accent)" />
      <path fill="var(--bg)" fillRule="evenodd" d="
        M47 44 C115 96 175 144 223 210 C270 146 333 94 399 44
        Q386 129 367 209 L347 234 Q362 231 378 232 L334 262
        L357 262 C285 303 265 348 223 403
        C180 348 159 303 88 262 L111 262 L67 232 Q80 231 99 234
        L79 210 Q60 128 47 44 Z
        M72 94 L94 203 L106 172 L148 184 Z
        M373 94 L351 203 L340 172 L298 184 Z
        M147 249 C180 261 190 272 199 293 C165 282 166 284 147 249 Z
        M299 249 C266 261 256 272 247 293 C281 282 280 284 299 249 Z
        M214 353 Q223 354 232 353 C244 353 238 363 231 368
        Q223 382 215 368 C208 363 202 353 214 353 Z" />
    </svg>
    <strong>Veyra</strong>
    <small className="release" title={t("Версия интерфейса LuCI", "LuCI interface version")}>
      {version.trim().replace("_", " ").replace("-r", " · r")}
    </small>
  </>;
}
