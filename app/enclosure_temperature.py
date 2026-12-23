from dataclasses import dataclass


@dataclass(frozen=True)
class TemperatureRange:
    min: int
    max: int


# 运营参考区间适用于系统记录的馆舍测点，单位为 °C。
TEMPERATURE_RANGES = {
    "E-001": TemperatureRange(4, 24),   # 棕熊馆
    "E-002": TemperatureRange(8, 25),   # 湿地鸟馆
    "E-003": TemperatureRange(3, 28),   # 骆驼馆
    "E-004": TemperatureRange(20, 29),  # 水豚馆
    "E-005": TemperatureRange(3, 25),   # 鹿苑
    "E-006": TemperatureRange(18, 28),  # 亚洲象馆
    "E-007": TemperatureRange(4, 25),   # 赤狐馆
    "E-008": TemperatureRange(15, 27),  # 猕猴馆
    "E-009": TemperatureRange(8, 23),   # 大熊猫馆
    "E-010": TemperatureRange(12, 27),  # 斑马馆
    "E-011": TemperatureRange(4, 25),   # 东北虎馆
    "E-012": TemperatureRange(18, 28),  # 长颈鹿馆
    "E-013": TemperatureRange(15, 28),  # 火烈鸟馆
    "E-014": TemperatureRange(8, 23),   # 小熊猫馆
    "E-015": TemperatureRange(3, 25),   # 羊驼舍
    "E-016": TemperatureRange(18, 29),  # 环尾狐猴馆
    "E-017": TemperatureRange(20, 30),  # 河马馆
}
