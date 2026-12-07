// Page extraite de StoryPlatform.tsx : chargée à la demande depuis App.tsx.
import { ShieldCheck } from 'lucide-react';
import { translateText as t } from '@/lib/localization';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { SiteLayout, useRemote, Container } from './StoryPlatform';

export function PolicyPage({ kind }: { kind: 'overview' | 'sources' | 'depiction' }) {
  const language = useSiteLanguage();
  const managedCode = kind === 'sources' ? 'sources' : kind === 'depiction' ? 'representation' : '';
  const { data: managedPolicy } = useRemote<{ title: string; body: string }>(
    managedCode ? `/policy/${managedCode}` : ''
  );
  const content = {
    overview: {
      title: 'منهجنا في صناعة الحكاية',
      intro: 'نريد لكل حكاية أن تجمع بين المتعة والأمانة واحترام القيم الإسلامية.',
      sections: [
        ['التوثيق قبل النشر', 'نراجع المصادر ونوضح للقارئ ما إذا كان المحتوى نصًا شرعيًا أو رواية تاريخية أو حكاية مستوحاة.'],
        ['مراجعة بشرية', 'تمر المواد بمراجعة تحريرية وشرعية مناسبة قبل نشرها، ولا تُعرض المسودات للقراء.'],
        ['احترام الأسرة', 'نراعي الفئة العمرية، ونوضح طبيعة المحتوى، ونتجنب المشاهد أو الصور غير الملائمة.']
      ]
    },
    sources: {
      title: 'المصادر والتوثيق',
      intro: 'الأمانة العلمية أساس مكتبتنا. نبيّن مصدر كل قصة ونفرّق بين الرواية الثابتة والسرد الإبداعي.',
      sections: [
        ['القرآن الكريم', 'تُذكر السورة والآيات عند الاستناد إلى نص قرآني، ويظل النص القرآني محفوظًا عن إعادة الصياغة.'],
        ['السنة النبوية', 'نذكر مرجع الحديث ودرجة صحته كلما توفرت، ولا ننسب حديثًا إلى النبي ﷺ بلا مرجع.'],
        ['التاريخ والحكايات المستوحاة', 'نميّز بين الوقائع التاريخية والحوار أو التفاصيل السردية المضافة للتقريب، ونوثّق المصادر المتاحة.']
      ]
    },
    depiction: {
      title: 'سياسة التصوير والتمثيل',
      intro: 'نلتزم بإنتاج بصري يحفظ حرمة الشخصيات المقدسة ويحترم اختلاف الآراء والمجتمعات الإسلامية.',
      sections: [
        ['عدم تجسيد الأنبياء', 'لا نُظهر الأنبياء في صورة أو رسم أو تمثيل مباشر، ولا نستخدم الصوت أو الصورة للإيحاء بتجسيدهم.'],
        ['الصحابة والشخصيات الدينية', 'نتجنب تجسيد الصحابة والشخصيات ذات المكانة الدينية بصريًا، ونستخدم بدائل مثل الخط والزخرفة والمناظر الرمزية.'],
        ['مراجعة المواد', 'يجب تأكيد الالتزام بهذه السياسة ومراجعة الصور والصوت والفيديو قبل النشر. يمكن للزائر الإبلاغ عن مادة غير ملائمة.']
      ]
    }
  }[kind];

  if (managedPolicy?.title && managedPolicy.body) {
    return <SiteLayout><main><Container className="max-w-4xl py-12 sm:py-16">
      <p className="text-sm font-semibold tracking-widest text-brand-ink">{t('قيمنا ومعاييرنا', language)}</p>
      <h1 className="mt-3 text-3xl font-semibold leading-relaxed text-brand-ink sm:text-4xl">{managedPolicy.title}</h1>
      <div className="mt-7 whitespace-pre-wrap rounded-2xl border border-line bg-surface p-6 leading-8 text-ink">{managedPolicy.body}</div>
    </Container></main></SiteLayout>;
  }
  return <SiteLayout><main><Container className="max-w-4xl py-12 sm:py-16">
    <p className="text-sm font-semibold tracking-widest text-brand-ink">قيمنا ومعاييرنا</p>
    <h1 className="mt-3 text-3xl font-semibold leading-relaxed text-brand-ink sm:text-4xl">{content.title}</h1>
    <p className="mt-5 text-lg leading-9 text-ink-muted">{content.intro}</p>
    <div className="mt-9 space-y-4">{content.sections.map(([title, description], index) => <article key={title} className="rounded-2xl border border-line bg-surface p-6 sm:p-7"><div className="flex items-start gap-4"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-soft font-semibold text-brand-ink">{String(index + 1).padStart(2, '0')}</span><div><h2 className="text-lg font-semibold text-brand-ink">{title}</h2><p className="mt-2 leading-8 text-ink-muted">{description}</p></div></div></article>)}</div>
    <div className="mt-8 flex items-center gap-2 rounded-2xl bg-brand-soft p-5 text-sm leading-7 text-brand-ink"><ShieldCheck size={20} className="shrink-0" /> نواصل تحسين هذه المعايير مع المراجعين والمتخصصين، ونراجع كل مادة قبل إتاحتها للقراء.</div>
  </Container></main></SiteLayout>;
}
