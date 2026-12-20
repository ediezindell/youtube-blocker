# YouTube 自動音声ブロック（子供用 Userscript）

iPadのSafari版YouTubeで、変なイントネーションの自動音声動画を
チャンネル単位・動画単位・キーワード単位で非表示にするユーザースクリプト。
維持費ゼロ。リストはiPad内のlocalStorageのみに保存し、外部送信はしない。

## できること

- 動画カード右上の ⊘ から「この動画をブロック」「このチャンネルをブロック」
- キーワードブロック（初期値: ゆっくり / 合成音声 / 自動音声 / 読み上げ / VOICEVOX / AIボイス。編集可）
- Shorts・関連動画・コメントの非表示（個別にON/OFF可）
- 自動再生を切る
- ブロック済み動画を直接開いた場合は画面を覆って再生を止める
- 左下の ⊘ ボタンから管理画面（追加・削除・設定・PIN・書き出し/読み込み）
- 保護者PINを設定すると、ブロック操作と管理画面にPINが必要になる

## 入れ方（iPad）

1. App Storeで無料の [Userscripts](https://apps.apple.com/us/app/userscripts/id1463298887) を入れる
2. Userscriptsアプリを一度開く（保存先フォルダが自動で作られる）
3. 設定 → Safari → 拡張機能 → Userscripts をONにし、youtube.com で許可する
4. `youtube-auto-voice-blocker.user.js` をファイルAppに保存し、Userscriptsの保存先フォルダへ移す
   （保存先はUserscriptsアプリで確認できる）
5. Safariで youtube.com を開き、左下に ⊘ ボタンが出れば動作している
6. 公式YouTubeアプリはスクリーンタイム等で塞ぐ（アプリ側には効かないため）

## 注意

- リストは www.youtube.com のlocalStorageに保存される。
  SafariのWebサイトデータを消すとリストも消えるので、管理画面の「書き出し」で
  JSONを控えておくと復旧できる
- リストはホストごとに分かれる（www.youtube.com と m.youtube.com は別）。
  普段使う方で管理すること。リダイレクトによる統一は無限再読み込みの原因になるためしない
- YouTube側の画面構造が変わると効かなくなることがある。その場合はスクリプト側の修正が必要
- 埋め込みプレイヤーや公式アプリ内の表示には効かない

## 参考実装
- chirag127/youtube-video-blocker-userscript (MIT)
  https://github.com/chirag127/youtube-video-blocker-userscript
  入れ子rendererの外側だけ処理する判定、カード/タイトルセレクタを参考にした。
