import { memo } from "react";
import { createPortal } from "react-dom";
import { t } from "./lang";
import tree from "./holiday.png?inline";
import "./holiday.css";

export function HolidayButton({ on, toggle }: { on: boolean; toggle: () => void }) {
  const label = t("Новогоднее оформление", "Holiday decorations");
  return (
    <button type="button" className="holiday" aria-pressed={on}
      aria-label={label} title={label} onClick={toggle}>
      <img src={tree} alt="" width="48" height="60" />
      {on && <svg aria-hidden="true" viewBox="0 0 144 180">
        {[[95, 15], [86, 52], [109, 69], [78, 88], [107, 101]].map(([cx, cy], i) =>
          <circle key={i} cx={cx} cy={cy} r={i ? 4 : 7} style={{ animationDelay: -i * 0.7 + "s" }} />
        )}
      </svg>}
    </button>
  );
}

// LuCI themes may transform the content area, trapping fixed descendants.
export const Holidays = memo(function Holidays() {
  return createPortal(
    <div id="veyra-holidays" aria-hidden="true">
      <div className="garland">
        {Array.from({ length: 24 }, (_, i) =>
          <svg key={i} viewBox="0 0 180 27">
            <path d="M0 1 Q90 23 180 1" stroke="#81858b" strokeWidth="1.5" fill="none" />
            {Array.from({ length: 6 }, (_, j) => {
              const x = 15 + j * 30;
              const y = 1 + 44 * (x / 180) * (1 - x / 180);
              const n = i * 6 + j;
              return (
                <g key={j} transform={`translate(${x} ${y}) rotate(${(j - 2.5) * 5})`}>
                  <path stroke="#686e74" strokeWidth="4" d="M0 0v4" />
                  <ellipse cx="0" cy="7" rx="3" ry="4.5" fill="currentColor"
                    color={["#ff5667", "#ffc44b", "#44deac", "#60abff", "#ca93ff"][n % 5]}
                    style={{ animationDelay: -((n * 7) % 17) * 0.19 + "s" }} />
                </g>
              );
            })}
          </svg>
        )}
      </div>
      {Array.from({ length: 46 }, (_, i) =>
        <i key={i} style={{
          left: (i * 61.803) % 100 + "%",
          width: 2 + i % 4 + "px",
          opacity: 0.35 + (i % 5) / 10,
          animationDuration: 12 + (i * 7) % 13 + "s",
          animationDelay: -((i * 3.71) % 25) + "s",
        }} />
      )}
    </div>,
    document.body,
  );
});
