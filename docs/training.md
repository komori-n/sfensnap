# 読み取りの仕組みと学習

## 局面図を読む手順

1. 罫線から盤を検出し、一定の位置と大きさに変形する
2. 畳み込みニューラルネットワークで、文字の位置、種類、上下の向きを出す。大きな図では、盤の周囲を拡大してもう一度読む
3. 決まった書式と駒台の並びに合う文字を、持ち駒として組み立てる
4. 座標の数字と先後の表示から、図の手前が先手か後手かを決める
5. 盤上と持ち駒の合計を40枚と比べ、矛盾や確信度の低い項目があれば利用者に確認を求める

`tools/reader.py` が Python 版で、`extension/src/vision/` はその移植である。規則を変えるときは両方を直し、`python tools/fixtures.py` で単体テストの正解を作り直す。

## 学習に使う画像

モデルは `tools/synth.py` が描く合成画像だけで学習した。既存の局面図の画像は使っていない。盤、駒、持ち駒の書式、周囲の文章や画面の部品を乱数で組み合わせ、文字ごとの正解も同時に作る。

| 素材 | ライセンス |
| --- | --- |
| Google Fonts の書体40ファイル | SIL Open Font License 1.1 |
| 東雲フォント | パブリックドメイン |
| M+ BITMAP FONTS | 制限のない独自のライセンス |
| [sunfish-shogi の駒画像](https://github.com/sunfish-shogi/shogi-images) 6セット | CC0 1.0 |
| Ka-hu の駒画像4セット | CC BY 4.0 |
| Little-Mage と CouchTomato87 の駒画像1セット | CC BY 4.0 |

CC BY 4.0 の駒画像は [Lishogi](https://github.com/WandererXII/lishogi) の収録版を使い、大きさ、形、濃さを変えて描いた。各ファイルの取得元、ライセンス、ハッシュは `tools/sources.json` にある。素材そのものはリポジトリに含めない。

## 学習の手順

Python 3.12 以降と CUDA を使える GPU を前提とする。コマンドはリポジトリの直下で実行する。

```sh
pip install -r tools/requirements-train.txt
python tools/collect.py --fetch   # 素材を data/ に取得し、ハッシュを確かめる
python tools/pieces.py            # 駒画像をまとめる
python tools/train.py --minutes 90 --out data/detector.pt
python tools/export.py data/detector.pt model/detector.onnx
```

公開中のモデルは5段階、計485分の学習で作った。最初の90分の後、合成画像に見た目の種類を加えながら、`--init` で前の段階の重みを引き継いだ。段階ごとの生成器は残していないため、上の手順で同じ重みは再現できない。

`tools/export.py` は重みを半精度で保存し、読み込み時に単精度へ戻す形に変換する。計算の精度を保ったまま、ファイルを約9.7MBから約4.8MBに減らせる。

## 検査

```sh
python tools/test_reader.py
python tools/evaluate_synth.py model/detector.onnx 0 200  # 合成画像200件の持ち駒を採点する
```
