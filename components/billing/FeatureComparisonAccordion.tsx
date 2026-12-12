import React, { useState } from 'react';
import { 
  Check, X, ChevronDown, ChevronUp, Layers, 
  HelpCircle, Sparkles, Shield, Cpu, Headphones, Users, FileText
} from 'lucide-react';

interface FeatureCategory {
  categoryName: string;
  icon: React.ReactNode;
  features: {
    name: string;
    description: string;
    starter: boolean | string;
    business: boolean | string;
    pro: boolean | string;
    enterprise: boolean | string;
  }[];
}

const COMPARISON_DATA: FeatureCategory[] = [
  {
    categoryName: '전화 · 녹음',
    icon: <Headphones size={16} className="text-primary" />,
    features: [
      {
        name: '안드로이드 앱 자동 연속 전화',
        description: 'PC에서 누르면 내 폰이 전화를 걸고, 다음 번호로 이어서 겁니다',
        starter: true,
        business: true,
        pro: true,
        enterprise: true,
      },
      {
        name: '녹음 파일 자동 압축',
        description: '폰에서 녹음 파일을 작게 압축해 올려 데이터와 저장 공간을 아낍니다',
        starter: true,
        business: true,
        pro: true,
        enterprise: true,
      },
      {
        name: '녹음 듣기 · 대화록 이동',
        description: '배속 재생, 구간 반복, 대화록 문장을 누르면 그 위치부터 재생',
        starter: true,
        business: true,
        pro: true,
        enterprise: true,
      },
      {
        name: '통화 녹음 파일 보관 기간',
        description: '모든 통화 녹음 파일의 클라우드 안전 보관 기간 (만료 후 21일 유예 뒤 파일 삭제, AI 요약 유지)',
        starter: '180일 보관',
        business: '180일 보관',
        pro: '180일 보관',
        enterprise: '180일 보관',
      },
      {
        name: '녹음 만료 전 일괄 백업',
        description: '만료 30일 전부터 알림, 삭제 예정 녹음을 한꺼번에 내려받기',
        starter: true,
        business: true,
        pro: true,
        enterprise: true,
      },
    ],
  },
  {
    categoryName: 'AI 요약 · 교육',
    icon: <Cpu size={16} className="text-primary" />,
    features: [
      {
        name: 'AI 통화 대화록 · 채무 정리',
        description: '통화가 끝나면 녹음을 AI가 정리해 채무·소득·가족 정보를 뽑아 줍니다',
        starter: true,
        business: true,
        pro: true,
        enterprise: true,
      },
      {
        name: 'AI 가상 고객 모의콜 연습',
        description: '신입 교육용으로 성격·사정이 다른 가상 고객과 통화 연습',
        starter: true,
        business: true,
        pro: true,
        enterprise: true,
      },
      {
        name: '모의콜 AI 채점 · 피드백',
        description: '모의콜 연습이 끝나면 AI가 응대 내용을 채점하고 고칠 점을 알려 줍니다',
        starter: false,
        business: true,
        pro: true,
        enterprise: true,
      },
    ],
  },
  {
    categoryName: '조직 관리 · 보안 · 배분',
    icon: <Users size={16} className="text-primary" />,
    features: [
      {
        name: '팀별 실적 대시보드 & 팀장 권한 분리',
        description: '조직별 팀장에게 소속 팀원 리드 및 실적만 열람 권한 부여',
        starter: false,
        business: true,
        pro: true,
        enterprise: true,
      },
      {
        name: '사무실 텔레그램 방 리드 전달 봇',
        description: '버튼 한 번으로 사무실 방에 요약을 보내고, 사무실 답장은 그 리드에 자동 연결',
        starter: false,
        business: true,
        pro: true,
        enterprise: true,
      },
      {
        name: '화면 워터마크 · 번호 가리기',
        description: '보는 사람 이름 워터마크, 상담원 화면 전화번호 가운데 4자리 가리기',
        starter: false,
        business: true,
        pro: true,
        enterprise: true,
      },
      {
        name: '관리자 등급별 권한 설정',
        description: '팀장 · 수석 팀장 · 총괄 실장별로 정산 · 리드 · 광고 권한을 나눕니다',
        starter: false,
        business: false,
        pro: true,
        enterprise: true,
      },
      {
        name: '엑셀 리드 대량 등록 · 자동 나누기',
        description: '엑셀로 올린 리드를 순번 · 균형 · 수량 기준으로 상담원에게 나눕니다',
        starter: false,
        business: false,
        pro: true,
        enterprise: true,
      },
    ],
  },
  {
    categoryName: '고객 지원',
    icon: <Shield size={16} className="text-primary" />,
    features: [
      {
        name: '기본 기술 지원 (이메일 · 1:1 문의)',
        description: '영업일에 기술 문의에 답변합니다',
        starter: true,
        business: true,
        pro: true,
        enterprise: true,
      },
      {
        name: '도입 안내 · 우선 기술 지원',
        description: '도입 초기 폰 앱 설치와 설정을 먼저 도와드립니다',
        starter: false,
        business: true,
        pro: true,
        enterprise: true,
      },
      {
        name: '리드 보관함 · 휴지통 자동 정리',
        description: '오래된 리드를 정한 규칙대로 보관함과 휴지통으로 옮깁니다',
        starter: false,
        business: false,
        pro: true,
        enterprise: true,
      },
      {
        name: '1:1 도입 지원',
        description: '대규모 센터 도입 일정에 맞춰 1:1로 지원합니다',
        starter: false,
        business: false,
        pro: false,
        enterprise: true,
      },
      {
        name: '별도 서면 계약 · 연동 협의',
        description: '서면 계약서와 필요한 연동은 따로 협의합니다',
        starter: false,
        business: false,
        pro: false,
        enterprise: true,
      },
    ],
  },
];

export const FeatureComparisonAccordion: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="bg-card text-card-foreground rounded-xl border border-border shadow-xs overflow-hidden transition-colors">
      {/* Accordion Trigger Header */}
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="w-full p-5 sm:p-6 flex items-center justify-between text-left hover:bg-muted/40 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0 shadow-2xs">
            <Layers size={20} strokeWidth={1.75} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-primary">
                1:1 스펙 대조
              </span>
              <span className="text-xs text-muted-foreground">•</span>
              <span className="text-xs text-muted-foreground">
                전체 기능 상세 매트릭스
              </span>
            </div>
            <h3 className="text-base sm:text-lg font-bold text-foreground mt-0.5">
              모든 플랜별 전체 기능 상세 비교 매트릭스
            </h3>
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground hover:text-foreground">
          <span>{isOpen ? '비교표 접기' : '모든 기능 자세히 비교하기'}</span>
          {isOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </div>
      </button>

      {/* Accordion Content Table */}
      {isOpen && (
        <div className="border-t border-border overflow-x-auto animate-fadeIn">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="bg-muted/40 border-b border-border">
                <th className="p-4 font-bold text-foreground w-2/5">기능 명세</th>
                <th className="p-4 font-bold text-center text-muted-foreground w-[15%]">스타터</th>
                <th className="p-4 font-bold text-center text-primary bg-primary/10 border-x border-primary/20 w-[15%]">
                  비즈니스 ★
                </th>
                <th className="p-4 font-bold text-center text-muted-foreground w-[15%]">프로</th>
                <th className="p-4 font-bold text-center text-muted-foreground w-[15%]">엔터프라이즈</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {COMPARISON_DATA.map((cat, catIdx) => (
                <React.Fragment key={catIdx}>
                  {/* Category Header Row */}
                  <tr className="bg-muted/60 font-bold text-foreground border-y border-border">
                    <td colSpan={5} className="py-2.5 px-4 flex items-center gap-2 text-xs font-extrabold text-foreground">
                      {cat.icon}
                      <span>{cat.categoryName}</span>
                    </td>
                  </tr>

                  {/* Feature Rows */}
                  {cat.features.map((item, fIdx) => (
                    <tr key={fIdx} className="hover:bg-muted/30 transition-colors">
                      <td className="p-4">
                        <div className="font-semibold text-foreground">
                          {item.name}
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          {item.description}
                        </div>
                      </td>

                      {/* Starter */}
                      <td className="p-4 text-center">
                        {typeof item.starter === 'string' ? (
                          <span className="font-bold text-foreground font-mono">{item.starter}</span>
                        ) : item.starter ? (
                          <Check size={16} className="text-primary mx-auto" strokeWidth={2.5} />
                        ) : (
                          <X size={16} className="text-muted-foreground/30 mx-auto" />
                        )}
                      </td>

                      {/* Business (추천 열 강조) */}
                      <td className="p-4 text-center bg-primary/5 border-x border-primary/20">
                        {typeof item.business === 'string' ? (
                          <span className="font-bold text-primary font-mono">{item.business}</span>
                        ) : item.business ? (
                          <Check size={16} className="text-primary mx-auto" strokeWidth={2.5} />
                        ) : (
                          <X size={16} className="text-muted-foreground/30 mx-auto" />
                        )}
                      </td>

                      {/* Pro */}
                      <td className="p-4 text-center">
                        {typeof item.pro === 'string' ? (
                          <span className="font-bold text-foreground font-mono">{item.pro}</span>
                        ) : item.pro ? (
                          <Check size={16} className="text-primary mx-auto" strokeWidth={2.5} />
                        ) : (
                          <X size={16} className="text-muted-foreground/30 mx-auto" />
                        )}
                      </td>

                      {/* Enterprise */}
                      <td className="p-4 text-center">
                        {typeof item.enterprise === 'string' ? (
                          <span className="font-bold text-foreground font-mono">{item.enterprise}</span>
                        ) : item.enterprise ? (
                          <Check size={16} className="text-primary mx-auto" strokeWidth={2.5} />
                        ) : (
                          <X size={16} className="text-muted-foreground/30 mx-auto" />
                        )}
                      </td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
