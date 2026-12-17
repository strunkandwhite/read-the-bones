"use client";

import { colorIdentityGradient } from "@/core/manaColors";

interface DraftBoardCellProps {
  cardName: string | null;
  colorIdentity: string[];
  isActive?: boolean;
  isMyColumn?: boolean;
  /** True when this cell's seat opted out of data collection. */
  isRedacted?: boolean;
  /** Pick number this cell represents, used with latestPickN to decide whether
   * a redacted seat's future (not-yet-drafted) picks should stay blank. */
  pickN?: number;
  /** Most recent pick number recorded for the draft. */
  latestPickN?: number;
}

function CellContent({
  cardName,
  colorIdentity,
}: {
  cardName: string | null;
  colorIdentity: string[];
}) {
  return (
    <div
      style={{
        padding: "4px 6px",
        height: "24px",
        display: "flex",
        alignItems: "center",
        color: cardName ? "#e0e0e0" : "#555",
        overflow: "hidden",
      }}
    >
      {cardName && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "3px",
            width: "100%",
            overflow: "hidden",
          }}
        >
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              flex: 1,
              minWidth: 0,
              fontSize: "11px",
              lineHeight: "1.2",
            }}
            title={cardName}
          >
            {cardName}
          </span>
          {colorIdentity.length > 0 && (
            <span style={{ display: "flex", gap: "1px", flexShrink: 0 }}>
              {colorIdentity.map((color) => (
                <img
                  key={color}
                  src={`/mana/${color}.svg`}
                  alt={color}
                  width={12}
                  height={12}
                  style={{ display: "block" }}
                />
              ))}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** Full table cell (td) for a draft board pick. */
export function DraftBoardCell({
  cardName,
  colorIdentity,
  isActive = false,
  isMyColumn = false,
  isRedacted = false,
  pickN,
  latestPickN,
}: DraftBoardCellProps) {
  // A redacted seat's pick position that has already happened (pickN <= latestPickN)
  // shows the literal marker instead of a blank cell — no pick_events row is ever
  // stored for an opted-out seat, so there is nothing else to derive it from. A
  // redacted position not yet reached stays blank like any other future pick.
  const showRedacted =
    isRedacted && pickN !== undefined && latestPickN !== undefined && pickN <= latestPickN;

  const displayName = showRedacted ? "[REDACTED]" : cardName;

  // Tint picks by color identity (layered over the my-column blue so both show).
  const colorTint = cardName !== null ? colorIdentityGradient(colorIdentity) : null;

  return (
    <td
      style={{
        padding: 0,
        minWidth: "130px",
        position: "relative",
        backgroundColor: isMyColumn ? "rgba(59,130,246,0.06)" : "transparent",
        backgroundImage: colorTint ?? undefined,
        border: isActive ? "2px dashed #3b82f6" : "1px solid #333",
        animation: isActive ? "pulse-border 1.5s ease-in-out infinite" : undefined,
      }}
    >
      <CellContent cardName={displayName} colorIdentity={colorIdentity} />
    </td>
  );
}
