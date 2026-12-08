# Azure Face: Limited Access, attributes, recognition models and liveness

For Face detection, identification, verification, person groups and liveness
calls that return `403 UnsupportedFeature`, `400 BadArgument` or `404`. Image
format and size checks: [image inspector](image-analysis-and-read.md#workflow)
with `--target face-detect`.

Responsible use: explain the gate and the approval path only. Never suggest
ways to bypass Limited Access, or to infer identity, emotion or gender by other
means.

## `403 InvalidRequest/UnsupportedFeature`

Because the response uses the generic message `"Invalid request has been sent"`,
check which gated operation or attribute triggered it:

| Trigger | Learn | Fix |
|---|---|---|
| `returnFaceId=true`, Identify, Verify, Find Similar, or creating a person group | Limited Access: needs an approved registration, S0 or E0 only (not F0). Detection without face ID needs no registration | Apply through the Face Recognition intake form (`https://aka.ms/facerecognition`); until approved, use detection without `returnFaceId` |
| Liveness session create or get | Liveness is a gated feature (intake form) | Same |
| `returnFaceAttributes` with `emotion` or `gender` | Retired | Remove |
| `age`, `smile`, `facialHair`, `hair`, `makeup` | Limited (deprecated for general use; for an approved responsible use case, contact `azureface@microsoft.com` per the Face detection attributes page) | Remove |

Other attributes (`accessories`, `blur`, `exposure`, `glasses`, `headPose`,
`mask`, `noise`, `occlusion`, `qualityForRecognition`) remain. `mask` needs
`detectionModel=detection_03`; requesting it with `detection_01` returns
`400 BadArgument` listing the allowed attributes.

**Verify:** detection without `returnFaceId` and without retired attributes
returns `200`.

## Recognition models and groups (Learn)

- A person group or face list keeps the `recognitionModel` it was created with;
  detect faces with the **same** model, otherwise Identify, Verify, Find Similar
  and Group fail with `400 BadArgument 'recognitionModel' is incompatible`.
  Default is `recognition_01`; Learn recommends `recognition_04` for new work.
- Face IDs live 24 hours by default (`faceIdTimeToLive`).
- After adding persons or faces, train the group again and wait for training
  to finish before Identify.

## Inputs (Learn)

JPEG, PNG, GIF (first frame), BMP; 1 KB to 6 MB (smaller files return
`400 InvalidImageSize` "Image size is too small"). Smallest detectable face is
36 x 36 px in a 1920 x 1080 image, proportionally larger in bigger images; for
Identify and Verify use frontal faces of at least 200 x 200 px.

## Liveness

Only the **app server** creates the session and queries the result; the client
response does not contain the decision (Learn). `404 SessionNotFound` means the
session ID expired or doesn't exist; `InvalidTokenLifetime` requires
`authTokenTimeToLiveInSeconds` from 60 to 86400 (Learn error codes). Passive
mode can fail in bright light ("Environment not supported", Learn).

## Sources

- [Limited Access for Face](https://learn.microsoft.com/azure/foundry/responsible-ai/computer-vision/limited-access-identity) | [Face error codes](https://learn.microsoft.com/azure/ai-services/face/reference-face-error-codes) | [Face detection concepts](https://learn.microsoft.com/azure/ai-services/face/concept-face-detection)
- [Specify a recognition model](https://learn.microsoft.com/azure/ai-services/face/how-to/specify-recognition-model) | [Verify Face To Face REST (200 x 200 px guidance)](https://learn.microsoft.com/rest/api/face/face-recognition-operations/verify-face-to-face)
- [Face liveness detection concepts](https://learn.microsoft.com/azure/ai-services/face/concept-face-liveness-detection#liveness-detection-modes) | [Liveness tutorial](https://learn.microsoft.com/azure/ai-services/face/tutorials/liveness)
