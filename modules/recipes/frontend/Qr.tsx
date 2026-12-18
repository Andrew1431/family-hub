import { useMemo } from "react";
import qrcode from "qrcode-generator";

/**
 * A QR code as inline SVG. Deliberately black on a white tile whatever the
 * theme: phone cameras need the contrast (and the quiet border) to read it.
 */
export function Qr({ value, size = 148 }: { value: string; size?: number }) {
  const { count, path } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
    }
    return { count: n, path: d };
  }, [value]);

  const quiet = 2; // modules of white margin
  return (
    <svg
      width={size}
      height={size}
      viewBox={`${-quiet} ${-quiet} ${count + quiet * 2} ${count + quiet * 2}`}
      className="shrink-0 rounded-lg"
      style={{ background: "#fff" }}
      role="img"
      aria-label="QR code to add a photo from a phone"
      shapeRendering="crispEdges"
    >
      <path d={path} fill="#000" />
    </svg>
  );
}
