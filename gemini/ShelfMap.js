// 棚の地図(2026-12-22 レオ)。利用者のためではなく、位置推定の結果を人に見せるためのもの
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { SHELVES, MONITOR, AISLE_W, MAP_LEN, mapX } from "../thesis/shelfMap";

const SHELF_H = 26;

// pos: { side, x, sd, shelf } か null / dist: 棚までの距離(mm)か null / heading: 度か null / target: { side, x, shelf } か null
export default function ShelfMap({ pos, dist, heading, target }) {
  const [w, setW] = useState(0);
  const aisle = (w * AISLE_W) / MAP_LEN;
  const top = { A: 0, B: SHELF_H + aisle };
  const px = pos ? Math.max(0, Math.min(1, mapX(pos.side, pos.x))) * w : 0;
  const away = pos ? Math.min(aisle - 8, ((dist ?? 700) * w) / MAP_LEN) : 0;
  const py = pos ? (pos.side === "A" ? SHELF_H + away : SHELF_H + aisle - away) : 0;
  const r = pos ? Math.max(8, (pos.sd * w) / MAP_LEN) : 0;
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={[styles.map, { height: 2 * SHELF_H + aisle }]} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
        <View style={[styles.box, styles.monitor, { left: MONITOR.left * w, width: MONITOR.width * w, top: 0 }]}><Text style={styles.small}>モニター</Text></View>
        {SHELVES.map((s) => (
          <View key={s.shelf} style={[styles.box, pos?.shelf === s.shelf && styles.here, target?.shelf === s.shelf && styles.goal, { left: s.left * w, width: s.width * w, top: top[s.side] }]}>
            <Text style={styles.no}>棚{s.shelf}</Text>
          </View>
        ))}
        {target && <View style={[styles.star, { left: mapX(target.side, target.x) * w - 5, top: target.side === "A" ? SHELF_H - 5 : SHELF_H + aisle - 5 }]} />}
        {pos && (
          <>
            <View style={[styles.range, { left: px - r, top: py - 8, width: 2 * r }]} />
            <View style={[styles.cart, { left: px - 17, top: py - 9, transform: [{ rotate: `${heading ?? 0}deg` }], opacity: heading === null ? 0.35 : 1 }]}>
              <View style={styles.nose} /><View style={styles.body} />
            </View>
            <View style={[styles.dot, { left: px - 6, top: py - 6 }]} />
          </>
        )}
        {!pos && <Text style={[styles.wait, { top: SHELF_H + aisle / 2 - 10 }]}>位置はまだ分からない</Text>}
      </View>
      <Text style={styles.note}>赤い点: 今の位置　薄い赤: 誤差の幅　黄色: 目的の商品　← 進む向き</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  map: { width: "100%", backgroundColor: "#10162b", borderRadius: 6, overflow: "hidden" },
  box: { position: "absolute", height: SHELF_H, backgroundColor: "#33415c", borderWidth: 1, borderColor: "#10162b", alignItems: "center", justifyContent: "center" },
  monitor: { backgroundColor: "#1d2438" },
  here: { backgroundColor: "#2f8f74" },
  goal: { borderColor: "#ffd166", borderWidth: 2 },
  no: { color: "#fff", fontSize: 12, fontWeight: "bold" },
  small: { color: "#8892a6", fontSize: 9 },
  star: { position: "absolute", width: 10, height: 10, borderRadius: 5, backgroundColor: "#ffd166" },
  range: { position: "absolute", height: 16, borderRadius: 8, backgroundColor: "rgba(255,77,90,0.3)" },
  cart: { position: "absolute", width: 34, height: 18, flexDirection: "row", alignItems: "center" },
  nose: { width: 0, height: 0, borderTopWidth: 7, borderBottomWidth: 7, borderRightWidth: 9, borderTopColor: "transparent", borderBottomColor: "transparent", borderRightColor: "#dfe6f3" },
  body: { flex: 1, height: 14, borderWidth: 2, borderColor: "#dfe6f3", borderRadius: 2 },
  dot: { position: "absolute", width: 12, height: 12, borderRadius: 6, backgroundColor: "#ff4d5a", borderWidth: 1, borderColor: "#fff" },
  wait: { position: "absolute", width: "100%", textAlign: "center", color: "#8892a6", fontSize: 13 },
  note: { color: "#8892a6", fontSize: 11, textAlign: "center", marginTop: 3, marginBottom: 6 },
});
