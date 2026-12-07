# Slack 이모지 일괄 등록

여러 이미지를 Slack 사용자 지정 이모지로 한 번에 등록하는 Chrome 확장입니다. [Slack Emoji Meister](https://chromewebstore.google.com/detail/slack-emoji-meister/omcnknklnilbbnoioiaibdkhoonlmdnj)처럼 Chrome에 로그인된 Slack 세션으로 등록합니다.

## 설치

1. `chrome://extensions`를 엽니다.
2. 개발자 모드를 켭니다.
3. '압축해제된 확장 프로그램 로드'에서 이 폴더를 고릅니다.
4. 확장 아이콘을 누르면 등록 화면이 새 탭으로 열립니다.

Chrome에서 해당 워크스페이스에 로그인되어 있어야 합니다.

## 동작

- 이모지 이름은 파일명에서 확장자를 뗀 값입니다. 한글은 NFC로 맞춰 등록합니다. macOS 파일 선택 창은 파일명을 자모 분리형(NFD)으로 넘기는데, 이 이름으로 등록하면 화면에는 같아 보여도 입력으로는 검색되지 않습니다.
- 기존 이모지와 이름이 겹치면 새 이미지와 기존 이모지를 나란히 보여 줍니다. 처리 방법은 이름 변경, 삭제 후 등록, 건너뛰기 중에서 고릅니다. NFC로 맞췄을 때만 같아지는 이름도 중복으로 봅니다.
- 기존 이모지를 삭제할 권한이 없으면 이름을 변경해 등록하는 것만 허용합니다.

## 테스트

```bash
node --test core.test.mjs
```
