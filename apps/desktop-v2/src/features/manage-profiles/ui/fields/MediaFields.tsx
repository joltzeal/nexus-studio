import { Input, Switch } from "@proxyshard/shardx-ui-kit";
import { SelectField, optionsOf } from "../../../../shared/ui/SelectField";
import { MEDIA_COUNT_OPTIONS } from "../../../../shared/constants";
import { claimsMobile } from "../../../../entities/profile";
import { useT } from "../../../../shared/i18n";
import { SectionHeading } from "./SectionHeading";
import type { FieldProps } from "./types";

export function MediaFields({ f, u }: FieldProps) {
  const t = useT();
  return (
    <>
      <div className="mt-2.5">
        <SectionHeading>{t("inlineEditor.mediaDevicesHeading")}</SectionHeading>
      </div>
      <div className="grid grid-cols-3 gap-[12px]">
        <SelectField label={t("inlineEditor.micLabel")} value={f.media_audio_in} onChange={(v) => u("media_audio_in", v)} options={optionsOf(MEDIA_COUNT_OPTIONS)} />
        <SelectField label={t("inlineEditor.speakersLabel")} value={f.media_audio_out} onChange={(v) => u("media_audio_out", v)} options={optionsOf(MEDIA_COUNT_OPTIONS)} />
        <SelectField label={t("inlineEditor.webcamLabel")} value={f.media_video_in} onChange={(v) => u("media_video_in", v)} options={optionsOf(MEDIA_COUNT_OPTIONS)} />
      </div>
      <SelectField
        label={t("inlineEditor.cameraSourceLabel")}
        value={f.camera_source}
        onChange={(value) => u("camera_source", value as typeof f.camera_source)}
        options={[
          { value: "inherit", label: t("inlineEditor.cameraSourceInherit") },
          { value: "virtual", label: t("inlineEditor.cameraSourceVirtual") },
          { value: "obs", label: t("inlineEditor.cameraSourceObs") },
          { value: "host", label: t("inlineEditor.cameraSourceHost") },
        ]}
      />
      <p className="m-0 -mt-1 text-secondary text-text-soft-400">
        {t("inlineEditor.cameraSourceHelp")}
      </p>
      {f.media_video_in > 0 && (
        <div className="flex flex-col gap-[8px]">
          {Array.from({ length: f.media_video_in }, (_, index) => (
            <Input
              key={index}
              label={
                f.media_video_in > 1
                  ? `${t("inlineEditor.webcamLabelName")} ${index + 1}`
                  : t("inlineEditor.webcamLabelName")
              }
              inputSize="xsmall"
              wrapperClassName="gap-[6px]"
              maxLength={160}
              value={f.media_video_labels?.[index] ?? ""}
              placeholder={t("inlineEditor.webcamLabelPlaceholder")}
              onChange={(event) => {
                const next = Array.from(
                  { length: f.media_video_in },
                  (_, item) => f.media_video_labels?.[item] ?? "",
                );
                next[index] = event.target.value;
                u("media_video_labels", next);
              }}
            />
          ))}
          <p className="m-0 -mt-1 text-secondary text-text-soft-400">
            {t("inlineEditor.webcamLabelHelp")}
          </p>
        </div>
      )}

      {claimsMobile(f) && (
        <>
          <div className="mt-2.5">
            <SectionHeading>{t("inlineEditor.mediaHeading")}</SectionHeading>
          </div>
          <Switch
            label={t("inlineEditor.androidMediaLabel")}
            checked={f.android_media}
            onChange={(checked) => u("android_media", checked)}
          />
          <p className="m-0 -mt-1 text-secondary text-text-soft-400">
            {t("inlineEditor.androidMediaHelp")}
          </p>
        </>
      )}
    </>
  );
}
