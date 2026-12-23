# 基于RGB-D多模态目标跟踪与多智能体协作的动物园日常监管系统的设计与实现

这是本地运行的园区管理员工作台。可查看动物档案、录入观察、查看馆舍温湿度、创建与完成饲养巡检任务，并通过问答读取同一份业务数据。首次启动会创建 SQLite 业务表，数据由园区实际录入。

## 在 Windows 启动

在项目目录中执行。当前电脑已安装毕设 Python 环境时，可直接运行。

```powershell
.\start.ps1 -PythonPath 'D:/Apps/anaconda3/envs/graduationDesign/python.exe'
```

在新环境中，先用 Python 3.12 和 pnpm 安装依赖，再启动。

```powershell
python -m venv backend/.venv
.\backend\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
pnpm.cmd --dir frontend install --frozen-lockfile
.\start.ps1
```

浏览器访问 [管理员工作台](http://127.0.0.1:8000/) 或 [接口文档](http://127.0.0.1:8000/docs)。修改前端源码后可通过 `-Build` 重新构建。`-Port` 可以选择其他本地端口。SQLite 默认写入 `backend/data/zoo.sqlite3`，可通过 `ZOO_DB_PATH` 指定另一份数据库。

## 连接数据库并录入档案

在 PyCharm 的「数据源和驱动程序」中选择 SQLite。连接类型使用 `default`，文件选择 `E:\毕设\动物园\backend\data\zoo.sqlite3`。URL 会自动生成，也可以直接填写 `jdbc:sqlite:E:/毕设/动物园/backend/data/zoo.sqlite3`。下载 SQLite 驱动后测试连接。

先在 `enclosures` 录入馆舍，再在 `animals` 录入动物，并把 `enclosure_id` 指向实际馆舍。动物档案录好后，可以在后台录入观察记录、创建或完成任务。观察和任务分别存于 `observations` 与 `tasks`。

馆舍环境记录包含测点、记录时间和来源。园区室外天气区域显示和风天气的实况气温、体感温度及三日预报。

## 使用协作问答

在「智能问答」里，可以先按动物名称或编号查询当天的观察记录，再问「昨天呢？」或「它所在馆舍的温度呢？」。后端按会话读取最近 6 轮问答，用来判断追问里的对象、日期和事项。会话保存在 SQLite 中，刷新页面后可以继续追问。

调度智能体通过 LangGraph 把问题分派给相关专业智能体。各智能体将查询结果写入本轮共享状态，复核时可查看同伴的记录并请求补查。后端在原查询范围内执行补查，第二轮复核会读取同伴意见和补查结果。随后由模型根据证据撰写答复。页面实时显示分派、查询、复核、补查和答复生成，并列出引用的业务记录。

在 `backend/.env` 中配置 `LLM_BASE_URL`、`LLM_MODEL` 和 `LLM_API_KEY` 后重启后端。模型服务需要同时支持 Chat Completions 的工具调用和文本生成。当前问题、最近几轮问答的片段和本次查询提取的证据会发送给已配置的模型服务。模型不可用时，系统仍可按规则查询并整理记录，页面会标明答复的生成方式。

## 接入园区天气

在同一份 `backend/.env` 中填写和风天气控制台的 `QWEATHER_API_HOST` 和 `QWEATHER_API_KEY`。`QWEATHER_LOCATION` 填园区坐标，按经度、纬度顺序写入，使用英文逗号。`QWEATHER_LOCATION_NAME` 用来显示园区名称，可以留空。保存后重启后端，气象页面和问答会读取实况和三日预报。可用 `/api/weather` 核对更新时间和来源。 [API Host](https://dev.qweather.com/docs/configuration/api-host/) · [身份认证](https://dev.qweather.com/docs/configuration/authentication/)

## RGB-D 跟踪

在「RGB-D 跟踪」页面选择动物序列或上传普通视频。移动到需要开始的帧，在 RGB 画面上拖动框线，框住一个目标后启动跟踪。画面上的框用线条显示，处理完成后可以逐帧回放并查看跟踪得分。任务历史保存在 `backend/data/tracking-jobs/`。

当前模型为 **SUTrack-T224**。RGBD1K 动物序列同步回放 RGB 和深度帧，推理时将彩色图像与原始 16 位深度生成的伪彩图拼成六通道输入。普通视频自动使用 RGB 跟踪，页面显示彩色画面。支持 MP4、MOV、AVI、MKV、WebM 和 M4V，单文件最多 200 MiB 和 6,000 帧，上传后可以从序列列表重新打开。页面用得分低于 `0.2` 标记低可信结果。

RGB-D 任务会逐帧检查深度。遇到帧缺失、无法解码、尺寸不符，或上一可信目标框内的有效深度像素不足一半时，SUTrack 会使用 RGB 接管。连续至少三帧深度完全相同、目标区域的 RGB 明显变化时，也会触发接管。深度连续三帧通过检查后恢复融合。若起始帧缺少可用深度，RGB 分支先跟踪，确认目标位置后再建立 RGB-D 模板。回放会显示实际跟踪模式、深度状态和目标区域的有效深度比例。

这套规则参考了 MICTracker 先评估深度是否有助于跟踪、再决定是否融合的思路。系统沿用 SUTrack-T224 权重，以深度有效比例和时序检查作为规则基线。缺帧测试参考 FlexTrack 的逐帧缺失设置，保留原始 RGB 帧号和时间戳。 [MICTracker](https://link.springer.com/article/10.1007/s11263-026-03048-y) · [FlexTrack](https://arxiv.org/abs/2507.05899)

填写「目标描述」时，任务采用 SUTrack 的 RGB-L 模式。先在起始帧框选目标，再填写简短描述，例如 `the white deer near the fence`。模型将描述与彩色帧一起用于跟踪，任务历史会保存描述。RGBD1K 序列和上传视频都可使用这个模式。 [SUTrack 官方 RGB-L 用法](https://github.com/chenxin-dlut/SUTrack#sutrack-for-multi-modal-tracking)

### 带视频证据的巡检复核

打开已完成的跟踪任务，在「视频证据复核」中选取一帧或一段已处理画面，关联动物或馆舍，填写复核人和备注后保存。关联动物时，系统会将复核同步到观察记录。复核记录不会修改动物档案状态。观察记录、巡检任务和问答引用均可打开原片段。

在已保存的复核记录中选择「制定巡检任务」，可生成建议并查看依据，也可以直接填写任务。系统会核对同馆舍的待办巡检。填写视频第一帧的实际开拍时间后，还会查询所选片段前后各 30 分钟的馆舍温湿度。确认负责人和截止时间后才会派单。任务完成时可填写现场处理结果，随后在问答中按动物或馆舍查询视频复核及处理记录。

RGBD1K 序列生成的记录会标明「演示」。演示任务可用于展示派单和完成流程，不触发园区逾期告警。启用模型服务时，巡检建议会使用已确认的备注、片段信息和业务记录，本地视频帧不会上传到模型服务。

`backend/.env` 中的 `RGBD1K_ROOT` 指向 `list.txt` 和各序列所在目录。本机配置为 `E:/dataset/sequences_RGBD1K/sequences_RGBD1K`，其中可读取 12 个动物序列。数据保留在原目录。

运行文件放在 `backend/data/tracking-runtime/`。该目录下使用独立的 `venv`、官方 `SUTrack` 和 `CLIP` 源码，以及 `sutrack_t224.pth.tar` 完整权重。替换位置时可填写 `.env.example` 中对应的路径设置。

在 RTX 5060 这类 RTX 50 系列显卡上，可在独立环境中安装以下依赖。业务 API 使用自己的 `requirements.txt`。

```powershell
$trackingPython = 'data/tracking-runtime/venv/Scripts/python.exe'
& $trackingPython -m pip install torch==2.8.0 torchvision==0.23.0 --index-url https://download.pytorch.org/whl/cu128
& $trackingPython -m pip install -r requirements-tracking.txt
```

论文实验可将 SPT 作为 RGBD1K 原论文基线，在同一批动物序列、相同初始框和相同指标下和 SUTrack 重测。 [RGBD1K](https://github.com/xuefeng-zhu5/RGBD1K) · [SPT](https://github.com/xuefeng-zhu5/SPT) · [SUTrack 权重](https://github.com/chenxin-dlut/SUTrack/blob/main/MODEL_ZOO.md) · [OpenAI CLIP](https://github.com/openai/CLIP)
