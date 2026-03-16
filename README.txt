Camera Map App - Quick Start

1. Open firebase-config.js
2. Paste your Firebase config values במקום ה-placeholderים.
3. In Firebase Firestore, create a database.
4. Create collection name: cameras
5. For a quick internal test, you can temporarily use open Firestore rules, for example:

rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /cameras/{document=**} {
      allow read, write: if true;
    }
  }
}

6. Upload all files to your GitHub repository root.
7. Enable GitHub Pages.
8. Open the published site.

Saved fields:
- lat
- lng
- createdBy
- dateText
- timeText
- cameraAzimuth
- fov
- displayRange
- houseMarking
- isPtz
- createdAt
- updatedAt

Main capabilities:
- map centered on the user
- click map -> create camera
- PTZ checkbox
- camera sector display on map
- popup with details
- edit existing camera
- move camera by selecting a new point on the map
- local settings for default name / FOV / range
