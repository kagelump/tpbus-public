import type { Lang } from './i18n';

// The city feeds name a route's operator in Chinese only. These are the operators' English names as Taiwan's transport data service (TDX)
// publishes them, without "Co., Ltd.". The spellings are the companies' own, so they can differ from the place's ("Tamshui Bus", Tamsui
// District). An operator that isn't here keeps its Chinese name.
const COMPANIES: Record<string, string> = {
  三重客運: 'San Chung Bus',
  中壢客運: 'Chungli Bus',
  中興大業巴士: 'Zhongxing Bus',
  中興巴士: 'Zhongxing Bus',
  亞聯客運: 'Yalian Bus',
  亞通客運: 'Ya Tong Bus',
  光華巴士: 'Kuang-Hua Bus',
  和欣客運: 'Ho-Hsin Bus',
  國光客運: 'Kuo-Kuang Bus',
  基隆客運: 'Keelung Bus',
  大南汽車: 'Danan Bus',
  大有巴士: 'CitiAir Bus',
  大都會客運: 'Metropolitan Bus',
  指南客運: 'Zhinan Bus',
  新北客運: 'New Taipei Bus',
  新店客運: 'Sindian Bus',
  新竹客運: 'Hsinchu Bus',
  日豪客運: 'RiHao Bus',
  東南客運: 'Southeast Bus',
  桃園客運: 'Taoyuan Bus',
  欣欣客運: 'Shin-Shin Bus',
  汎航通運: 'Formosa Fairway',
  泰樂客運: 'TaiLe Bus',
  淡水客運: 'Tamshui Bus',
  皇家客運: 'Royal Bus',
  統聯客運: 'Ubus',
  臺北客運: 'Taipei Bus',
  葛瑪蘭客運: 'Kamalan Bus',
  豪泰客運: 'HowTai Bus',
  首都客運: 'Capital Bus',
};
/** New Taipei districts whose offices (區公所) run the free community buses. */
const DISTRICTS: Record<string, string> = {
  三峽: 'Sanxia',
  三芝: 'Sanzhi',
  三重: 'Sanchong',
  中和: 'Zhonghe',
  八里: 'Bali',
  坪林: 'Pinglin',
  平溪: 'Pingxi',
  新店: 'Xindian',
  新莊: 'Xinzhuang',
  林口: 'Linkou',
  樹林: 'Shulin',
  永和: 'Yonghe',
  汐止: 'Xizhi',
  泰山: 'Taishan',
  淡水: 'Tamsui',
  深坑: 'Shenkeng',
  瑞芳: 'Ruifang',
  石門: 'Shimen',
  萬里: 'Wanli',
  蘆洲: 'Luzhou',
  貢寮: 'Gongliao',
  金山: 'Jinshan',
  雙溪: 'Shuangxi',
  鶯歌: 'Yingge',
};

const one = (zh: string): string => {
  const district = zh.endsWith('區公所') && DISTRICTS[zh.slice(0, -3)];
  return district ? `${district} District Office` : (COMPANIES[zh] ?? zh);
};

/** A route's operator in the rider's language; a jointly run coach route names several ("國光客運、光華巴士"). */
export const operatorText = (lang: Lang, zh: string): string => (lang === 'en' ? zh.split('、').map(one).join(', ') : zh);
