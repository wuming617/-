# 芯位刷课助手 · 更新源

本仓库仅用于「芯位刷课助手」桌面版的刷课脚本在线更新，不包含登录信息或用户数据。

- `update/xinwei-shuake.user.js`：当前刷课脚本
- `update/latest.json`：更新清单

当前版本：**v1.6.1**

桌面版启动时会读取 `update/latest.json`：

```text
https://raw.githubusercontent.com/wuming617/-/main/update/latest.json
```

更新下载后会校验 SHA-256、版本号和用户脚本头，并缓存到本机。

如有问题，欢迎反馈：huiy1100853@163.com
