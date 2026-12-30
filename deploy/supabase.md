# GitHub Pages 跨设备共享预约

公开网页只保存界面代码和连接信息。日程、房间信息和口令摘要保存在独立的 Supabase 项目中。首次启用前，请确认预约信息允许存放在所选项目地区，并用实际使用的校园网和手机网络测试访问。

## 初始化数据库

1. 在 [Supabase 控制台](https://supabase.com/dashboard) 创建专用项目，选择合适的地区，启用 Data API。保留 `public` 为可访问 schema，切勿把 `room_private` 加入 Exposed schemas。
2. 打开 SQL Editor，以项目所有者身份执行完整的 [supabase.sql](./supabase.sql)。脚本创建四间初始会议室，不导入个人信息。重复执行会保留现有房间、预约与口令。
3. 首次运行结果中的 `group_code` 是群口令，通过群内私密渠道发给预约人。`admin_code` 是管理口令，仅交给管理员。如果结果丢失，请按下文轮换。数据库只保存摘要，重跑安装脚本无法找回原口令。
4. 从项目 Connect 或 Settings → API Keys 复制 Project URL 和 Publishable key（以 `sb_publishable_` 开头）。浏览器只使用公开密钥，切勿把数据库密码、`service_role`、`sb_secret_`、群口令、管理口令或真实预约信息提交至仓库。

## 连接网页

将项目地址和公开密钥填入 [public/config.js](../public/config.js)，项目地址末尾无需斜杠。下方仅展示格式。

```js
export const cloud = {
  url: 'https://PROJECT.supabase.co',
  key: 'sb_publishable_...'
};
```

同时把 `public/index.html` 中的 `connect-src` 域名改为同一项目地址。更新后重新发布 GitHub Pages，使用正式网址验证。通过 `localhost` 或局域网 IP 访问时，网页连接本地服务。本地数据与云端数据彼此独立。

## 手机与电脑联调

1. 在两台设备上打开已发布的页面。输入错误群口令时，页面应拒绝查询。两端输入正确口令后，应看到同一份房间列表。
2. 用测试姓名和虚构电话在设备甲预约明天 09:00 至 10:00。设备乙刷新后，按日期和房号查到该预约，能查看预约人，普通成员无法修改或撤销甲的预约。
3. 两端分别准备同一个空闲房间、同一天的 10:00 至 11:00，同时提交。只有一端能预约成功，另一端应收到冲突提示。09:00 至 10:00 的原预约可以与新预约相接。
4. 管理员在设备乙输入管理口令，尝试停用再启用一个房间。停用期间原记录保留，不能新增该房间的预约。测试完请撤销全部测试预约。

## 轮换口令

在 SQL Editor 单独执行需要的那一条，妥善保存新值。旧口令随即失效，房间和预约保留。口令失效无法清除已被查看、导出或截图的内容。

```sql
-- 群成员变化或群口令泄露时，重新生成群口令。
select * from room_private.rotate_keys('group');

-- 管理员变化或管理口令泄露时，重新生成管理口令。
select * from room_private.rotate_keys('admin');
```

## 权限与限制

- 持有群口令的成员可读取全部日程。姓名由成员自行填写，系统不核验真实身份。联系电话必填，请使用可在群内分享的号码，避免提交学号和敏感会议内容。
- 预约列表只返回 `hasPhone`。通过群口令验证后，使用 `action: "contact"` 加预约 `id` 可读单条号码。这种做法减少列表携带的个人信息，不限制持有群口令的人逐条查询。新建和改约均要求有效的 `phone`，旧记录查看和取消不受影响。本浏览器保存的姓名电话只用于自动填写，不参与鉴权。
- 预约的修改和撤销依靠浏览器生成的随机设备凭据。更换浏览器、清除网站数据或使用不同的微信内置浏览器后，请联系管理员协助。管理员需要群口令与管理口令，可以管理房间及他人预约。取消会删除该条记录。
- 预约日期按北京时间计算，查询区间首尾都计入，最多 93 天。时段使用当天的整分钟，全天为 0 至 1440。同一房间同一天的时段由 PostgreSQL 排斥约束检查，相接允许，重叠拒绝。
- 公开接口仅为 `POST /rest/v1/rpc/room_api`。请求头使用 `apikey` 和 `Content-Type: application/json`，JSON 请求体形如 `{"payload":{…}}`。业务失败时返回 `error` 和 `kind` 两个字段，即使 HTTP 状态为 200 也需判断。错误码包括 `access`、`permission`、`validation` 和 `conflict`。
- 数据表位于私有 schema，启用 RLS，网页角色没有表访问权限。公开函数通过受限私有函数执行业务检查。群口令和管理口令使用随机值，应用未实现按 IP 限流。请留意项目用量与异常请求，口令外泄时及时轮换。

参考 [Supabase API 密钥](https://supabase.com/docs/guides/getting-started/api-keys)、[函数权限](https://supabase.com/docs/guides/database/functions)、[行级安全策略](https://supabase.com/docs/guides/database/postgres/row-level-security) 和 [PostgreSQL 范围排斥约束](https://www.postgresql.org/docs/current/rangetypes.html#RANGETYPES-CONSTRAINT)。
