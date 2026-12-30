# sfensnap

![sfensnap: 将棋の局面図を SFEN・KIF に](store/banner.png)

将棋の局面図の画像を読み取り SFEN や KIF に変換するツールです。

- [ウェブ版](https://komori-n.github.io/sfensnap/): 画像をドラッグ&ドロップして使います
- [Chrome 拡張](https://chromewebstore.google.com/detail/jadamdodcgkcnfnbihgjdjindcghnold): 見ているページの局面図を、その場で選んで使います

どちらも取得画像を外部へ送信せず、お使いのブラウザ上でのみ処理をします。詳しくは[プライバシーポリシー](https://komori-n.github.io/sfensnap/privacy.html)を参照してください。

## 得意な図と苦手な図

| 図 | 読み取り |
| --- | --- |
| 白黒の局面図 | 得意 |
| 色付きの局面図 | 間違えやすい |
| 盤の一部だけの図、盤の写真 | 非対応 |

成銀、成桂、成香は字の形が似ていて、取り違えることがあります。確認が必要な項目は黄色で示しますが、印のない誤りが残ることもあるので、コピーする前に元の図と見比べてください。

## リポジトリの構成

| 場所 | 内容 |
| --- | --- |
| [`extension/`](extension/README.md) | Chrome 拡張とウェブ版。画面と読み取りの処理は共通 |
| `model/detector.onnx` | 文字の位置、種類、上下の向きを出す学習済みモデル |
| `tools/` | 学習用の合成画像の生成、モデルの学習、読み取りの規則の Python 版 |
| `docs/training.md` | 読み取りの仕組み、学習の方法、使った素材 |
| `store/` | Chrome ウェブストアの掲載文と画像 |

## 学習に使った画像

モデルの学習に使った画像は、すべて `tools/synth.py` が手元で生成した合成画像です。本やウェブページ、対局アプリなどの局面図は、学習に使っていません。

合成画像の部品には、次の素材を使いました。

- 駒画像: クリエイティブ・コモンズの CC0 1.0 または CC BY 4.0 で公開されているもの。これを使わず、書体だけで駒を描いた合成画像もあります
- 書体: SIL Open Font License のもの、パブリックドメインの東雲フォント、自由に使える M+ BITMAP FONTS

作者名、取得元、ライセンスの一覧は [THIRD_PARTY.txt](extension/static/THIRD_PARTY.txt) を、生成と学習の方法は [docs/training.md](docs/training.md) を参照してください。素材のファイルは、このリポジトリに含めていません。

## ライセンス

ソースコードと学習済みモデル `model/detector.onnx` は [MIT License](LICENSE) で公開しています。学習に使った素材のライセンスは [THIRD_PARTY.txt](extension/static/THIRD_PARTY.txt) を参照してください。
