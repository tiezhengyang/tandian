param([string]$InputPath, [string]$OutputPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  if ($env:LOCAL_VOICE -and $env:SHOP_REEL_VOICE_CULTURE -eq 'zh-CN') { $voice.SelectVoice($env:LOCAL_VOICE) }
  else { $voice.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::NotSet, [System.Speech.Synthesis.VoiceAge]::NotSet, 0, [Globalization.CultureInfo]::GetCultureInfo($env:SHOP_REEL_VOICE_CULTURE)) }
  $voice.Rate = [int]$env:SHOP_REEL_VOICE_RATE
  $voice.SetOutputToWaveFile($OutputPath)
  $text = [IO.File]::ReadAllText($InputPath, [Text.Encoding]::UTF8)
  $pitch = [int]$env:SHOP_REEL_VOICE_PITCH
  if ($pitch -eq 0) { $voice.Speak($text) }
  else {
    $pitchText = $pitch.ToString('+0;-0')
    $locale = $env:SHOP_REEL_VOICE_CULTURE
    $spoken = [Security.SecurityElement]::Escape($text)
    $voice.SpeakSsml("<speak version='1.0' xml:lang='$locale' xmlns='http://www.w3.org/2001/10/synthesis'><prosody pitch='$pitchText%'>$spoken</prosody></speak>")
  }
} finally {
  $voice.Dispose()
}
