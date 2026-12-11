# 存档修正（Him）

## 改动
1. 旧存档没有 `chapterEndDone`。停在第 15 天或第 41 天天数卡上的旧存档，读档时直接显示天数卡，不再补出章节结束页。带 `chapterEndDone: null` 的新存档（停在章节结束页）读档后仍显示章节结束页。
2. 在章节结束页存档时，存档位的天数和章节按结束页卡片显示：第一章结束页为「第 14 天 · 第一章」，第二章结束页为「第 40 天 · 第二章」。

## 截图
- `{desktop,mobile}-old-day15.png`、`{desktop,mobile}-old-day41.png`：读旧存档，直接进入第 15 / 41 天天数卡。
- `{desktop,mobile}-new-null-day15-slots.png`、`{desktop,mobile}-new-null-day41-slots.png`：章节结束页存的档，栏位显示第 14 天 / 第 40 天。
- `{desktop,mobile}-new-null-*-reload.png`：读回这些存档，仍停在章节结束页。
