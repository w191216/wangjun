# PSS 助手 · 像素星舰船员合成

本地部署的像素星舰（Pixel Starships，国际服）辅助工具，当前版本聚焦**船员合成路径**。

## 功能（v0.1）

- **合成计算**：录入你拥有的船员（含仓库库存，手动添加或导入 JSON），选择一个可合成的目标船员，求解器给出：
  - 从低档到高档的操作步骤（`A + B → C`）
  - 合成后库存变化
  - 被耗光船员的提醒（不想被消耗的船员可点「保留」锁定）
  - 优化顺序：尽量保留每种船员至少 1 份 → 优先消耗多余重复 → 总操作步数最少
- **合成计划**：根据库存自动规划一整套合成操作。选流派时为该流派补齐缺口（尽量多补、不耗光每种船员、步数最少）；不选流派时优先用多余重复船员合成未拥有的新船员。默认保守模式（不消耗任何种类的最后一份），可勾选「允许消耗最后一份」尽力补齐；给出目标完成情况、操作步骤与库存变化。与流派选择联动（流派详情页「为该流派生成合成计划」）。
- **船员图鉴**：全部 557 名船员的资料与合成配方（作为产物 188~946 种配方 / 作为材料最多 96 种配方），支持搜索、**按星级分类筛选（1★~7★）**、仅看可合成、配方互相跳转。
- **船员头像**：每个人物的像素头像已从官方素材目录下载并裁剪到本地 `data/static/crew_images/`（557 张，约 6 MB），界面所有列表、合成步骤、库存变化都带头像。
- **中文资料（来自 PSS-CRS.docx）**：全站优先显示中文名（附英文名）；图鉴详情展示属性（初始/满级）、技能（名称、强度、当前/上限描述）、团队效果（团队名、组合人数、效果、触发条件、数值机制）与同团队成员；支持按 34 个团队筛选、按中文名/英文名/技能/团队搜索。
- **流派参考**：结构化流派卡片页（10 级过渡 3 个 + 14 级转型 9 个）。点击流派查看房间搭配、**需要的船员（按定位分组：跑修/导航/武器/科技/引擎/传的人）**，并根据「我的船员」库存计算**流派成型进度**（百分比、每组满足度、差哪些船员各差几个）；支持传人 6 选 1 方案对比；另含推荐过渡 4★/5★ 船员列表。
- **装备**：全部 2,375 件 Equipment 物品（武器 298 / 头部 281 / 身体 245 / 腿部 245 / 饰品 241 / 宠物 26 / 材料 87 / 其他 952），含图标、稀有度、属性加成、描述；详情展示**合成所需材料（直接）**、总消耗（矿物/气体/合成次数/建造时间）、**完整合成路径树**、基础材料汇总、按顺序执行的合成步骤，以及"用于合成"（被哪些物品当材料）。
- **不登录可用**：以上全部功能无需登录。
- **登录导入（可选）**：点右上角「登录导入（可选）」，输入 PSS 邮箱密码（仅发送给本机后端用于官方 API 登录，不保存、不写日志），只读拉取账号下的船员列表并预览，可「覆盖导入」或「合并到现有库存」；也可随时退出登录。会话凭据保存在本机 `data/tokens.json`（权限 600），过期自动用 refresh_token 续期。不登录不影响任何其他功能。

## 数据来源

国际服公开 API（`api.pixelstarships.com`，无需登录）：

- `CharacterService/ListAllCharacterDesigns2` → 557 个船员设计
- `CharacterService/PrestigeCharacterFrom` → 12,295 条去重合成配方（两同档船员 → 高一档船员）

刷新数据：

```bash
.venv/bin/python scripts/fetch_crew_data.py     # 船员设计与合成配方
.venv/bin/python scripts/fetch_crew_images.py   # 船员头像（官方 sprite 目录 → 本地 PNG）
.venv/bin/python scripts/import_crew_docx.py   # 从两个 Word 文档导入中文资料与流派攻略
.venv/bin/python scripts/fetch_item_data.py    # 装备/物品数据与图标（官方 API + sprite 图集）
```

星级对应关系（与社区站 PixyShip 一致）：Common 1★、Elite 2★、Unique 3★、Epic 4★、Hero 5★、Special 6★、Legendary 7★。

## 启动

```bash
# 方式一：双击 start.command（macOS），自动启动服务并打开浏览器
# 方式二：手动
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 18765
# 打开 http://127.0.0.1:18765
```

首次在新机器上部署：

```bash
uv sync
```

## 测试

```bash
.venv/bin/python -m pytest -q
```

## 目录

```
app/
  main.py             FastAPI 入口与路由
  crew_synthesis.py   数据加载 + 合成求解器（OR-Tools CP-SAT）
  static/             前端（原生 HTML/CSS/JS，无构建）
data/static/          船员设计/配方 JSON、crew_details.json（中文资料）、crew_teams.json（团队）、builds.json（流派结构化数据）、level10_guide.json、crew_images/、guide_images/、item_designs.json、item_images/
scripts/
  fetch_crew_data.py  从官方 API 刷新数据
  fetch_crew_images.py 下载/裁剪船员头像
  import_crew_docx.py 导入两个 Word 文档（资料表 + 流派攻略）
  probe_login.py      可选：API 账号登录验证（交互式隐藏输入密码）
  login_browser.py    官网浏览器登录（历史遗留，采集无需）
  fetch_pages.py      复用官网会话抓页面（历史遗留）
tests/                pytest
docs/设计方案.md      完整方案与决策记录
```


## 迁移到 Windows 笔记本

1. 把整个项目文件夹拷到 Windows（**不要拷 `.venv` 文件夹**，那是 macOS 的虚拟环境；`data/tokens.json`、`data/browser_profile`、`data/session.json` 是账号/浏览器会话，也建议不拷，到新机器重新登录即可）。
2. 在 Windows 安装：
   - Python 3.11 或更高版本（https://www.python.org/downloads/ ，安装时勾选 “Add python.exe to PATH”）
   - uv（PowerShell 中运行：`powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`）
3. 在项目文件夹里双击 **`start.bat`**：首次会自动 `uv sync --no-dev` 安装依赖（约 1-3 分钟），然后启动本地服务并打开浏览器（http://127.0.0.1:18765）。
4. 想放桌面的话：右键 `start.bat` → 发送到 → 桌面快捷方式，重命名为“PSS 助手”即可。
5. 账号登录数据不随项目迁移：在新电脑打开后进入「我的船员」点「从账号导入（登录）」重新登录一次即可。`data/static/` 里的船员/装备/流派数据是本地离线数据，会一起带过去。

> 注：`scripts/fetch_crew_images.py` / `import_crew_docx.py` 用到的 Pillow、python-docx 仅在重新抓取/导入数据时需要；日常运行不需要。`scripts/login_browser.py` 仅用于官网浏览器登录抓页面，与账号导入无关。
