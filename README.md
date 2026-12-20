# youtube-blocker

子供に変なイントネーションの自動音声動画を見せないための、YouTube用ユーザースクリプト。
チャンネル・動画・キーワード単位のブラックリストで非表示にする。

公式アプリではなくブラウザでYouTubeを見る前提。iPhone / iPad の Safari
（[Userscripts](https://apps.apple.com/us/app/userscripts/id1463298887) 拡張）での利用を想定しているが、
Tampermonkey 等の一般的なユーザースクリプトマネージャでも動くはず（未検証）。

リストは端末内の localStorage にのみ保存する。サーバーなし、課金なし、外部送信なし。
ただしチャンネル判定の補完に YouTube 公式の oEmbed への問い合わせを行う（後述）。

## 機能

- **チャンネルブロック**: 動画カード右上の ⊘ から「このチャンネルをブロック」。
  @ハンドル・チャンネルID・チャンネル名のいずれでも照合する
- **動画ブロック**: 同じく ⊘ から動画単位でブロック
- **キーワードブロック**: タイトル＋チャンネル名への部分一致。
  初期値は ゆっくり / 合成音声 / 自動音声 / 読み上げ / VOICEVOX / AIボイス（編集・削除可）
- **ブロック済み動画を開いたらトップへ戻す**: 直接URL・ミックスリスト・自動再生の次動画、
  いずれの経路でも再生ページで判定してトップページへリダイレクトする
- **表示の抑制**（個別に ON/OFF 可、初期値は全て ON）
  - Shorts（棚・導線・カード）
  - 関連動画
  - コメント
  - 自動再生
- **管理画面**: 左下の ⊘ ボタンから、リストの追加（動画URL / チャンネルURL / @ハンドル / キーワード）・
  削除、表示設定、保護者PIN、JSON の書き出し／読み込み
- **保護者PIN**: 設定すると、ブロック操作・管理画面・取り消しに PIN が必要になる。
  子供が勝手に解除できないようにするためのもの

## インストール

### iPhone / iPad（Safari + Userscripts）

1. App Store で無料の [Userscripts](https://apps.apple.com/us/app/userscripts/id1463298887) を入れる
2. Userscripts アプリを一度開く（保存先フォルダが自動で作られる）
3. 設定 → Safari → 拡張機能 → Userscripts を ON にし、youtube.com で常時許可する
4. [`youtube-auto-voice-blocker.user.js`](https://raw.githubusercontent.com/ediezindell/youtube-blocker/main/youtube-auto-voice-blocker.user.js)
   をファイルAppに保存し、Userscripts の保存先フォルダへ移す
   - 保存先フォルダに同名スクリプトを複数置かないこと（二重実行・競合の原因になる）
5. Safari で youtube.com を開き、左下に ⊘ ボタンが出れば動作している
6. 公式YouTubeアプリには効かないので、スクリーンタイム等でアプリ側を塞ぐ

`@updateURL` を設定してあるため、Userscripts 側で更新が検知できる。

### PC（Tampermonkey 等）

スクリプトの raw URL を開けばインストール画面になる。動作は未検証。

## 仕組みと制約

- **リストはホストごとに分かれる**（www.youtube.com と m.youtube.com は別々の localStorage）。
  普段使う方で管理すること。ホスト統一のためのリダイレクトは、YouTube 側のリダイレクトと
  往復して無限再読み込みになるため行わない
- **Safari のWebサイトデータを消すとリストも消える**。管理画面の書き出しで JSON を控えておくと復旧できる
- **チャンネル判定**: カードや再生ページの表示テキストからはチャンネルを安定して取れない
  （モバイル版は byline 要素が無く、アクセシビリティ名と実DOMが食い違う）。
  そのため判定は次の順で補完する
  1. ページ内データ（`ytInitialPlayerResponse` の `author` / `channelId`）
  2. YouTube 公式 oEmbed（`author_name` / `author_url`、APIキー不要）
  3. 同一オリジンの再生ページHTMLの取り直し
  - oEmbed への問い合わせは「どの動画のチャンネルか」を YouTube 自身に聞くもので、
    ブラックリスト自体が外部へ送られることはない
- **ブラックリスト方式の限界**: 未登録の自動音声チャンネルが最初に表示されることは防げない。
  見つけたら ⊘ で潰していく運用になる
- YouTube 側の画面構造が変わると効かなくなることがある
- 埋め込みプレイヤーや公式アプリ内の表示には効かない

## 開発

ビルドなし。`youtube-auto-voice-blocker.user.js` 単体が成果物。

```sh
node --check youtube-auto-voice-blocker.user.js
```

判定ロジックの一部（入れ子 renderer は外側だけ処理する、カード／タイトルセレクタ）は
[chirag127/youtube-video-blocker-userscript](https://github.com/chirag127/youtube-video-blocker-userscript)
（MIT）を参考にした。

## ライセンス

[MIT](LICENSE)
